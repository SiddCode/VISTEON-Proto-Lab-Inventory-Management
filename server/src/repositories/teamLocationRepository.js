const { sql, newUuid, isValidUuid, executeQuery, executeTransaction } = require('../config/db');
const { TRANSACTION_TYPES } = require('../config/constants');
const { mapRack, mapPin } = require('./mappers');

const hydrateRacksWithPins = async (rackRows, { activePinsOnly = false } = {}, tx = null) => {
  if (!rackRows || rackRows.length === 0) return [];
  const params = {};
  const rackIdsSql = rackRows
    .map((r, i) => {
      const k = `rid${i}`;
      params[k] = { type: sql.UniqueIdentifier, value: r.id };
      return `@${k}`;
    })
    .join(',');

  const activeFilter = activePinsOnly ? 'AND active = 1' : '';
  const pinsRes = await executeQuery(
    `SELECT * FROM dbo.TeamStoragePins WHERE rack_id IN (${rackIdsSql}) ${activeFilter} ORDER BY normalized_code ASC`,
    params,
    tx
  );
  const pinMap = new Map();
  for (const p of pinsRes.recordset) {
    if (!pinMap.has(p.rack_id)) pinMap.set(p.rack_id, []);
    pinMap.get(p.rack_id).push(p);
  }
  return rackRows.map((r) => mapRack(r, pinMap.get(r.id) || []));
};

const findRacks = async ({ owningTeam, includeInactive = true } = {}, tx = null) => {
  const activeClause = includeInactive ? '' : 'AND active = 1';
  const res = await executeQuery(
    `SELECT * FROM dbo.TeamStorageRacks WHERE owning_team = @team ${activeClause} ORDER BY normalized_name ASC`,
    { team: { type: sql.NVarChar(32), value: owningTeam } },
    tx
  );
  return hydrateRacksWithPins(res.recordset, { activePinsOnly: !includeInactive }, tx);
};

const findRackById = async (rackId, tx = null) => {
  if (!isValidUuid(String(rackId || ''))) return null;
  const res = await executeQuery(
    `SELECT TOP 1 * FROM dbo.TeamStorageRacks WHERE id = @id`,
    { id: { type: sql.UniqueIdentifier, value: String(rackId).trim() } },
    tx
  );
  if (!res.recordset[0]) return null;
  const hydrated = await hydrateRacksWithPins(res.recordset, { activePinsOnly: false }, tx);
  return hydrated[0] || null;
};

const findRackByTeamAndName = async (owningTeam, normalizedName, excludeRackId = null, tx = null) => {
  const extra = excludeRackId ? 'AND id <> @excludeId' : '';
  const res = await executeQuery(
    `SELECT TOP 1 * FROM dbo.TeamStorageRacks WHERE owning_team = @team AND normalized_name = @norm ${extra}`,
    {
      team: { type: sql.NVarChar(32), value: owningTeam },
      norm: { type: sql.NVarChar(120), value: String(normalizedName || '').trim().toUpperCase() },
      ...(excludeRackId ? { excludeId: { type: sql.UniqueIdentifier, value: excludeRackId } } : {}),
    },
    tx
  );
  if (!res.recordset[0]) return null;
  const hydrated = await hydrateRacksWithPins(res.recordset, { activePinsOnly: false }, tx);
  return hydrated[0] || null;
};

const countRacksByTeam = async (owningTeam, tx = null) => {
  const res = await executeQuery(
    `SELECT COUNT(1) AS cnt FROM dbo.TeamStorageRacks WHERE owning_team = @team`,
    { team: { type: sql.NVarChar(32), value: owningTeam } },
    tx
  );
  return Number(res.recordset[0]?.cnt || 0);
};

const createRackWithPins = async ({ owningTeam, name, description = '', pins = [], active = true, userId = null }, externalTx = null) => {
  const run = async (tx) => {
    const rackId = newUuid();
    const cleanName = String(name).trim();
    const normName = cleanName.toUpperCase();
    const now = new Date();

    await executeQuery(
      `INSERT INTO dbo.TeamStorageRacks (
        id, owning_team, name, normalized_name, description, active, created_by, updated_by, created_at, updated_at
      ) VALUES (
        @id, @team, @name, @norm, @desc, @active, @userId, @userId, @now, @now
      )`,
      {
        id: { type: sql.UniqueIdentifier, value: rackId },
        team: { type: sql.NVarChar(32), value: owningTeam },
        name: { type: sql.NVarChar(120), value: cleanName },
        norm: { type: sql.NVarChar(120), value: normName },
        desc: { type: sql.NVarChar(500), value: String(description || '').trim() },
        active: { type: sql.Bit, value: active ? 1 : 0 },
        userId: { type: sql.UniqueIdentifier, value: userId || null },
        now: { type: sql.DateTime2(3), value: now },
      },
      tx
    );

    for (const p of pins) {
      const code = String(typeof p === 'string' ? p : p?.code || '').trim();
      if (!code) continue;
      await executeQuery(
        `INSERT INTO dbo.TeamStoragePins (id, rack_id, code, normalized_code, active, created_at, updated_at)
         VALUES (@pid, @rackId, @code, @normCode, @pActive, @now, @now)`,
        {
          pid: { type: sql.UniqueIdentifier, value: newUuid() },
          rackId: { type: sql.UniqueIdentifier, value: rackId },
          code: { type: sql.NVarChar(80), value: code },
          normCode: { type: sql.NVarChar(80), value: code.toUpperCase() },
          pActive: { type: sql.Bit, value: p?.active === false ? 0 : 1 },
          now: { type: sql.DateTime2(3), value: now },
        },
        tx
      );
    }

    return findRackById(rackId, tx);
  };

  return externalTx ? run(externalTx) : executeTransaction(run);
};

const updateRackAndSyncBalances = async ({ rackId, name, description, active, user }) => {
  return executeTransaction(async (tx) => {
    const current = await findRackById(rackId, tx);
    if (!current) return null;

    const oldName = current.name;
    const nextActive = active !== undefined ? Boolean(active) : current.active;
    const nextDesc = description !== undefined ? String(description).trim() : current.description;
    const nextName = name !== undefined ? String(name).trim() : oldName;
    const nextNorm = nextName.toUpperCase();
    const renamed = nextName !== oldName;
    const now = new Date();

    await executeQuery(
      `UPDATE dbo.TeamStorageRacks
       SET name = @name, normalized_name = @norm, description = @desc, active = @active,
           updated_by = @userId, updated_at = @now
       WHERE id = @id`,
      {
        id: { type: sql.UniqueIdentifier, value: rackId },
        name: { type: sql.NVarChar(120), value: nextName },
        norm: { type: sql.NVarChar(120), value: nextNorm },
        desc: { type: sql.NVarChar(500), value: nextDesc },
        active: { type: sql.Bit, value: nextActive ? 1 : 0 },
        userId: { type: sql.UniqueIdentifier, value: user?._id || null },
        now: { type: sql.DateTime2(3), value: now },
      },
      tx
    );

    if (renamed) {
      const affectedRes = await executeQuery(
        `SELECT id, pin FROM dbo.TeamInventories
         WHERE owning_team = @team AND rack = @oldRack AND location_status = N'ASSIGNED'`,
        {
          team: { type: sql.NVarChar(32), value: current.owningTeam },
          oldRack: { type: sql.NVarChar(120), value: oldName },
        },
        tx
      );

      for (const bal of affectedRes.recordset) {
        await executeQuery(
          `UPDATE dbo.TeamInventories
           SET rack = @newRack, assigned_location = @assignedLoc, updated_at = @now
           WHERE id = @balId`,
          {
            balId: { type: sql.UniqueIdentifier, value: bal.id },
            newRack: { type: sql.NVarChar(120), value: nextName },
            assignedLoc: { type: sql.NVarChar(250), value: `${nextName} / ${bal.pin}` },
            now: { type: sql.DateTime2(3), value: now },
          },
          tx
        );

        await executeQuery(
          `INSERT INTO dbo.TeamInventoryLocationHistory (
            id, team_inventory_id, action, from_rack, from_pin, to_rack, to_pin, remarks, changed_by, changed_by_name, changed_at
          ) VALUES (
            @hid, @balId, N'RACK_RENAMED', @fromRack, @pin, @toRack, @pin, @rem, @userId, @userName, @now
          )`,
          {
            hid: { type: sql.UniqueIdentifier, value: newUuid() },
            balId: { type: sql.UniqueIdentifier, value: bal.id },
            fromRack: { type: sql.NVarChar(120), value: oldName },
            toRack: { type: sql.NVarChar(120), value: nextName },
            pin: { type: sql.NVarChar(120), value: bal.pin || '' },
            rem: { type: sql.NVarChar(sql.MAX), value: `Rack renamed in ${current.owningTeam} configuration` },
            userId: { type: sql.UniqueIdentifier, value: user?._id || null },
            userName: { type: sql.NVarChar(150), value: user?.name || 'System' },
            now: { type: sql.DateTime2(3), value: now },
          },
          tx
        );
      }

      await executeQuery(
        `UPDATE dbo.StockTransactions
         SET destination_rack = @newRack, updated_at = @now
         WHERE destination_team = @team AND destination_rack = @oldRack AND type IN (@t1, @t2)`,
        {
          newRack: { type: sql.NVarChar(120), value: nextName },
          team: { type: sql.NVarChar(32), value: current.owningTeam },
          oldRack: { type: sql.NVarChar(120), value: oldName },
          t1: { type: sql.NVarChar(32), value: TRANSACTION_TYPES.TRANSFER_IN },
          t2: { type: sql.NVarChar(32), value: TRANSACTION_TYPES.OUTWARD },
          now: { type: sql.DateTime2(3), value: now },
        },
        tx
      );
    }

    const updated = await findRackById(rackId, tx);
    return { rack: updated, renamed };
  });
};

const deleteRackById = async (rackId, tx = null) => {
  await executeQuery(
    `DELETE FROM dbo.TeamStorageRacks WHERE id = @id`,
    { id: { type: sql.UniqueIdentifier, value: rackId } },
    tx
  );
};

const addPinToRack = async ({ rackId, code, active = true, userId = null }, tx = null) => {
  const cleanCode = String(code).trim();
  const now = new Date();
  await executeQuery(
    `INSERT INTO dbo.TeamStoragePins (id, rack_id, code, normalized_code, active, created_at, updated_at)
     VALUES (@pid, @rackId, @code, @norm, @active, @now, @now)`,
    {
      pid: { type: sql.UniqueIdentifier, value: newUuid() },
      rackId: { type: sql.UniqueIdentifier, value: rackId },
      code: { type: sql.NVarChar(80), value: cleanCode },
      norm: { type: sql.NVarChar(80), value: cleanCode.toUpperCase() },
      active: { type: sql.Bit, value: active ? 1 : 0 },
      now: { type: sql.DateTime2(3), value: now },
    },
    tx
  );
  await executeQuery(
    `UPDATE dbo.TeamStorageRacks SET updated_by = @userId, updated_at = @now WHERE id = @rackId`,
    {
      rackId: { type: sql.UniqueIdentifier, value: rackId },
      userId: { type: sql.UniqueIdentifier, value: userId || null },
      now: { type: sql.DateTime2(3), value: now },
    },
    tx
  );
  return findRackById(rackId, tx);
};

const updatePinAndSyncBalances = async ({ rackId, pinId, code, active, user, subLabel = 'Pin' }) => {
  return executeTransaction(async (tx) => {
    const rackDoc = await findRackById(rackId, tx);
    if (!rackDoc) return { rack: null, pin: null, renamed: false };
    const pinDoc = rackDoc.pins.find((p) => String(p._id) === String(pinId));
    if (!pinDoc) return { rack: rackDoc, pin: null, renamed: false };

    const oldCode = pinDoc.code;
    const nextCode = code !== undefined ? String(code).trim() : oldCode;
    const nextActive = active !== undefined ? Boolean(active) : pinDoc.active;
    const renamed = nextCode !== oldCode;
    const now = new Date();

    await executeQuery(
      `UPDATE dbo.TeamStoragePins
       SET code = @code, normalized_code = @norm, active = @active, updated_at = @now
       WHERE id = @pinId AND rack_id = @rackId`,
      {
        pinId: { type: sql.UniqueIdentifier, value: pinId },
        rackId: { type: sql.UniqueIdentifier, value: rackId },
        code: { type: sql.NVarChar(80), value: nextCode },
        norm: { type: sql.NVarChar(80), value: nextCode.toUpperCase() },
        active: { type: sql.Bit, value: nextActive ? 1 : 0 },
        now: { type: sql.DateTime2(3), value: now },
      },
      tx
    );

    await executeQuery(
      `UPDATE dbo.TeamStorageRacks SET updated_by = @userId, updated_at = @now WHERE id = @rackId`,
      {
        rackId: { type: sql.UniqueIdentifier, value: rackId },
        userId: { type: sql.UniqueIdentifier, value: user?._id || null },
        now: { type: sql.DateTime2(3), value: now },
      },
      tx
    );

    if (renamed) {
      const affected = await executeQuery(
        `SELECT id FROM dbo.TeamInventories
         WHERE owning_team = @team AND rack = @rackName AND pin = @oldCode AND location_status = N'ASSIGNED'`,
        {
          team: { type: sql.NVarChar(32), value: rackDoc.owningTeam },
          rackName: { type: sql.NVarChar(120), value: rackDoc.name },
          oldCode: { type: sql.NVarChar(120), value: oldCode },
        },
        tx
      );

      for (const bal of affected.recordset) {
        await executeQuery(
          `UPDATE dbo.TeamInventories
           SET pin = @nextCode, bin = @nextCode, assigned_location = @assignedLoc, updated_at = @now
           WHERE id = @balId`,
          {
            balId: { type: sql.UniqueIdentifier, value: bal.id },
            nextCode: { type: sql.NVarChar(120), value: nextCode },
            assignedLoc: { type: sql.NVarChar(250), value: `${rackDoc.name} / ${nextCode}` },
            now: { type: sql.DateTime2(3), value: now },
          },
          tx
        );

        await executeQuery(
          `INSERT INTO dbo.TeamInventoryLocationHistory (
            id, team_inventory_id, action, from_rack, from_pin, to_rack, to_pin, remarks, changed_by, changed_by_name, changed_at
          ) VALUES (
            @hid, @balId, N'PIN_RENAMED', @rackName, @oldCode, @rackName, @nextCode, @rem, @userId, @userName, @now
          )`,
          {
            hid: { type: sql.UniqueIdentifier, value: newUuid() },
            balId: { type: sql.UniqueIdentifier, value: bal.id },
            rackName: { type: sql.NVarChar(120), value: rackDoc.name },
            oldCode: { type: sql.NVarChar(120), value: oldCode },
            nextCode: { type: sql.NVarChar(120), value: nextCode },
            rem: { type: sql.NVarChar(sql.MAX), value: `${subLabel} renamed under ${rackDoc.name} (${rackDoc.owningTeam})` },
            userId: { type: sql.UniqueIdentifier, value: user?._id || null },
            userName: { type: sql.NVarChar(150), value: user?.name || 'System' },
            now: { type: sql.DateTime2(3), value: now },
          },
          tx
        );
      }

      await executeQuery(
        `UPDATE dbo.StockTransactions
         SET destination_pin = @nextCode, updated_at = @now
         WHERE destination_team = @team AND destination_rack = @rackName AND destination_pin = @oldCode AND type IN (@t1, @t2)`,
        {
          nextCode: { type: sql.NVarChar(120), value: nextCode },
          team: { type: sql.NVarChar(32), value: rackDoc.owningTeam },
          rackName: { type: sql.NVarChar(120), value: rackDoc.name },
          oldCode: { type: sql.NVarChar(120), value: oldCode },
          t1: { type: sql.NVarChar(32), value: TRANSACTION_TYPES.TRANSFER_IN },
          t2: { type: sql.NVarChar(32), value: TRANSACTION_TYPES.OUTWARD },
          now: { type: sql.DateTime2(3), value: now },
        },
        tx
      );
    }

    const updatedRack = await findRackById(rackId, tx);
    const updatedPin = updatedRack.pins.find((p) => String(p._id) === String(pinId)) || mapPin({ id: pinId, code: nextCode });
    return { rack: updatedRack, pin: updatedPin, renamed };
  });
};

const deletePinFromRack = async ({ rackId, pinId, userId = null }, tx = null) => {
  const now = new Date();
  await executeQuery(
    `DELETE FROM dbo.TeamStoragePins WHERE id = @pinId AND rack_id = @rackId`,
    {
      pinId: { type: sql.UniqueIdentifier, value: pinId },
      rackId: { type: sql.UniqueIdentifier, value: rackId },
    },
    tx
  );
  await executeQuery(
    `UPDATE dbo.TeamStorageRacks SET updated_by = @userId, updated_at = @now WHERE id = @rackId`,
    {
      rackId: { type: sql.UniqueIdentifier, value: rackId },
      userId: { type: sql.UniqueIdentifier, value: userId || null },
      now: { type: sql.DateTime2(3), value: now },
    },
    tx
  );
  return findRackById(rackId, tx);
};

module.exports = {
  findRacks,
  findRackById,
  findRackByTeamAndName,
  countRacksByTeam,
  createRackWithPins,
  updateRackAndSyncBalances,
  deleteRackById,
  addPinToRack,
  updatePinAndSyncBalances,
  deletePinFromRack,
};
