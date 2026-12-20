const { sql, newUuid, isValidUuid, executeQuery, executeTransaction } = require('../config/db');
const { BALANCE_OWNING_TEAMS, INVENTORY_TEAM_LABELS, TRANSACTION_TYPES, WIP_ROLES } = require('../config/constants');
const { SqlWhereBuilder, mapTeamInventory, mapInventoryRecord, escapeSqlLike } = require('./mappers');

const SELECT_BALANCE_POPULATED = `
  SELECT ti.*,
         ir.part_number AS inv_part_number, ir.mpn AS inv_mpn, ir.tracking_id AS inv_tracking_id,
         ir.barcode AS inv_barcode, ir.program AS inv_program, ir.po_number AS inv_po_number,
         ir.tracking_mode AS inv_tracking_mode, ir.min_stock_threshold AS inv_min_stock_threshold,
         ir.rack AS inv_rack, ir.bin AS inv_bin, ir.storage_box AS inv_storage_box, ir.remarks AS inv_remarks,
         lb.name AS loc_by_name, lb.email AS loc_by_email, lb.team AS loc_by_team,
         tb.name AS trf_by_name, tb.email AS trf_by_email, tb.team AS trf_by_team
  FROM dbo.TeamInventories ti
  INNER JOIN dbo.InventoryRecords ir ON ir.id = ti.inventory_record_id AND ir.active = 1
  LEFT JOIN dbo.Users lb ON lb.id = ti.location_assigned_by
  LEFT JOIN dbo.Users tb ON tb.id = ti.last_transferred_by
`;

const hydrateLocationHistories = async (balanceRows, tx = null) => {
  if (!balanceRows || balanceRows.length === 0) return [];
  const params = {};
  const placeholders = balanceRows
    .map((b, idx) => {
      const k = `bid${idx}`;
      params[k] = { type: sql.UniqueIdentifier, value: b.id };
      return `@${k}`;
    })
    .join(',');

  const histRes = await executeQuery(
    `SELECT * FROM dbo.TeamInventoryLocationHistory
     WHERE team_inventory_id IN (${placeholders})
     ORDER BY changed_at ASC`,
    params,
    tx
  );

  const histMap = new Map();
  for (const h of histRes.recordset) {
    if (!histMap.has(h.team_inventory_id)) histMap.set(h.team_inventory_id, []);
    histMap.get(h.team_inventory_id).push(h);
  }
  return balanceRows.map((b) => mapTeamInventory(b, histMap.get(b.id) || []));
};

const getTeamInventoryTotals = async () => {
  const res = await executeQuery(`
    SELECT
      owning_team,
      SUM(available_quantity) AS total_units,
      SUM(CASE WHEN available_quantity > 0 THEN 1 ELSE 0 END) AS sku_count,
      COUNT(1) AS record_count
    FROM dbo.TeamInventories
    WHERE active = 1
    GROUP BY owning_team
  `);

  const totals = {
    FLA: { totalUnits: 0, skuCount: 0, recordCount: 0, label: INVENTORY_TEAM_LABELS.FLA },
    WIP_PROTO: { totalUnits: 0, skuCount: 0, recordCount: 0, label: INVENTORY_TEAM_LABELS.WIP_PROTO },
    WIP_VIPRA: { totalUnits: 0, skuCount: 0, recordCount: 0, label: INVENTORY_TEAM_LABELS.WIP_VIPRA },
    WIP_WARRANTY: { totalUnits: 0, skuCount: 0, recordCount: 0, label: INVENTORY_TEAM_LABELS.WIP_WARRANTY },
    FG_STORE: { totalUnits: 0, skuCount: 0, recordCount: 0, label: INVENTORY_TEAM_LABELS.FG_STORE },
  };

  for (const row of res.recordset) {
    if (totals[row.owning_team]) {
      totals[row.owning_team].totalUnits = Number(row.total_units || 0);
      totals[row.owning_team].skuCount = Number(row.sku_count || 0);
      totals[row.owning_team].recordCount = Number(row.record_count || 0);
    }
  }

  const consolidatedTotalUnits =
    totals.FLA.totalUnits +
    totals.WIP_PROTO.totalUnits +
    totals.WIP_VIPRA.totalUnits +
    totals.WIP_WARRANTY.totalUnits +
    totals.FG_STORE.totalUnits;

  return { totals, consolidatedTotalUnits };
};

const findByInventoryRecordIds = async (recordIds = [], { owningTeam = null } = {}) => {
  const validIds = (recordIds || []).map((x) => String(x || '').trim()).filter(isValidUuid);
  if (validIds.length === 0) return [];
  const params = {};
  const placeholders = validIds.map((idVal, idx) => {
    const k = `ir_${idx}`;
    params[k] = { type: sql.UniqueIdentifier, value: idVal };
    return `@${k}`;
  });
  let teamClause = '';
  if (owningTeam) {
    teamClause = 'AND owning_team = @owningTeam';
    params.owningTeam = { type: sql.NVarChar(32), value: owningTeam };
  }
  const res = await executeQuery(
    `SELECT * FROM dbo.TeamInventories
     WHERE active = 1 AND inventory_record_id IN (${placeholders.join(',')}) ${teamClause}`,
    params
  );
  return res.recordset.map((r) => ({
    _id: r.id,
    inventoryRecord: r.inventory_record_id,
    owningTeam: r.owning_team,
    availableQuantity: Number(r.available_quantity ?? 0),
    receivedQuantity: Number(r.received_quantity ?? 0),
    rack: r.rack,
    pin: r.pin,
    bin: r.bin,
    locationStatus: r.location_status,
    active: Boolean(r.active),
  }));
};

const findBalancesByTeam = async (owningTeam) => {
  const res = await executeQuery(
    `SELECT id, inventory_record_id, owning_team, available_quantity, rack, pin, bin, assigned_location, location_status
     FROM dbo.TeamInventories WHERE owning_team = @team AND active = 1`,
    { team: { type: sql.NVarChar(32), value: owningTeam } }
  );
  return res.recordset.map((r) => ({
    _id: r.id,
    inventoryRecord: r.inventory_record_id,
    owningTeam: r.owning_team,
    availableQuantity: Number(r.available_quantity ?? 0),
    rack: r.rack,
    pin: r.pin,
    bin: r.bin,
    assignedLocation: r.assigned_location,
    locationStatus: r.location_status,
  }));
};

const findTeamInventory = async ({
  effectiveTeam = 'ALL',
  isWip = false,
  q = '',
  program = 'ALL',
  rack = 'ALL',
  pin = 'ALL',
  locationStatus = 'ALL',
  includeZero = false,
  page = 1,
  limit = 10,
}) => {
  const wb = new SqlWhereBuilder(['ti.active = 1']);

  if (effectiveTeam && effectiveTeam !== 'ALL') {
    wb.addClause('ti.owning_team = @owningTeam', {
      owningTeam: { type: sql.NVarChar(32), value: effectiveTeam },
    });
  }
  if (!includeZero && (isWip || effectiveTeam !== 'FLA')) {
    wb.addClause('ti.available_quantity > 0');
  }
  if (locationStatus && locationStatus !== 'ALL') {
    wb.addClause('ti.location_status = @locStatus', {
      locStatus: { type: sql.NVarChar(32), value: locationStatus },
    });
  }
  if (rack && rack !== 'ALL') {
    wb.addClause('UPPER(ti.rack) = @rackFilter', {
      rackFilter: { type: sql.NVarChar(120), value: rack.trim().toUpperCase() },
    });
  }
  if (pin && pin !== 'ALL') {
    wb.addClause('UPPER(ti.pin) = @pinFilter', {
      pinFilter: { type: sql.NVarChar(120), value: pin.trim().toUpperCase() },
    });
  }
  if (program && program !== 'ALL') {
    wb.addClause('ir.program = @program', {
      program: { type: sql.NVarChar(120), value: program },
    });
  }
  if (q && q.trim()) {
    wb.addLikeSearch(
      ['ir.part_number', 'ir.mpn', 'ir.tracking_id', 'ir.barcode', 'ir.po_number'],
      q
    );
  }

  const orderBy =
    effectiveTeam === 'FLA'
      ? 'ORDER BY ti.received_date DESC, ti.id DESC'
      : 'ORDER BY ti.location_status ASC, ti.updated_at DESC, ti.id DESC';
  const offset = (page - 1) * limit;

  const teamBaseWhere = effectiveTeam && effectiveTeam !== 'ALL' ? 'AND owning_team = @owningTeam' : '';
  const rackBaseWhere =
    rack && rack !== 'ALL' ? 'AND UPPER(rack) = @rackBase' : '';
  const baseParams = {
    ...(effectiveTeam && effectiveTeam !== 'ALL' ? { owningTeam: { type: sql.NVarChar(32), value: effectiveTeam } } : {}),
    ...(rack && rack !== 'ALL' ? { rackBase: { type: sql.NVarChar(120), value: rack.trim().toUpperCase() } } : {}),
  };

  const [listRes, countAggRes, distinctRackRes, distinctPinRes] = await Promise.all([
    executeQuery(
      `${SELECT_BALANCE_POPULATED}
       ${wb.toSql()}
       ${orderBy}
       OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
      {
        ...wb.params,
        offset: { type: sql.Int, value: offset },
        limit: { type: sql.Int, value: limit },
      }
    ),
    executeQuery(
      `SELECT
         COUNT(1) AS total_items,
         ISNULL(SUM(ti.available_quantity), 0) AS total_units,
         ISNULL(SUM(CASE WHEN ti.available_quantity > 0 THEN 1 ELSE 0 END), 0) AS active_skus,
         ISNULL(SUM(CASE WHEN ti.available_quantity > 0 AND ti.location_status = N'LOCATION_PENDING' THEN 1 ELSE 0 END), 0) AS pending_locations
       FROM dbo.TeamInventories ti
       INNER JOIN dbo.InventoryRecords ir ON ir.id = ti.inventory_record_id AND ir.active = 1
       ${wb.toSql()}`,
      wb.params
    ),
    executeQuery(
      `SELECT DISTINCT rack FROM dbo.TeamInventories WHERE active = 1 AND available_quantity > 0 ${teamBaseWhere}`,
      baseParams
    ),
    executeQuery(
      `SELECT DISTINCT pin FROM dbo.TeamInventories WHERE active = 1 AND available_quantity > 0 ${teamBaseWhere} ${rackBaseWhere}`,
      baseParams
    ),
  ]);

  const items = await hydrateLocationHistories(listRes.recordset);
  const aggRow = countAggRes.recordset[0] || {};

  return {
    items,
    totalItems: Number(aggRow.total_items || 0),
    summary: {
      totalUnits: Number(aggRow.total_units || 0),
      activeSkus: Number(aggRow.active_skus || 0),
      pendingLocations: Number(aggRow.pending_locations || 0),
    },
    distinctRacks: distinctRackRes.recordset.map((r) => r.rack).filter(Boolean),
    distinctPins: distinctPinRes.recordset.map((r) => r.pin).filter(Boolean),
  };
};

const findConsolidatedInventory = async ({ q = '', program = 'ALL', page = 1, limit = 10 }) => {
  const wb = new SqlWhereBuilder(['ir.active = 1']);
  if (program && program !== 'ALL') {
    wb.addClause('ir.program = @program', { program: { type: sql.NVarChar(120), value: program } });
  }
  if (q && q.trim()) {
    wb.addLikeSearch(
      ['ir.part_number', 'ir.mpn', 'ir.tracking_id', 'ir.barcode', 'ir.supplier_name', 'ir.supplier_location'],
      q
    );
  }
  const offset = (page - 1) * limit;
  const [recRes, countRes] = await Promise.all([
    executeQuery(
      `SELECT ir.id, ir.part_number, ir.mpn, ir.tracking_id, ir.barcode, ir.program, ir.tracking_mode,
              ir.available_quantity, ir.min_stock_threshold, ir.rack, ir.bin, ir.storage_box, ir.last_inward_date
       FROM dbo.InventoryRecords ir
       ${wb.toSql()}
       ORDER BY ir.last_inward_date DESC, ir.id DESC
       OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
      {
        ...wb.params,
        offset: { type: sql.Int, value: offset },
        limit: { type: sql.Int, value: limit },
      }
    ),
    executeQuery(`SELECT COUNT(1) AS cnt FROM dbo.InventoryRecords ir ${wb.toSql()}`, wb.params),
  ]);

  const records = recRes.recordset.map((r) => ({
    _id: r.id,
    partNumber: r.part_number,
    mpn: r.mpn,
    trackingId: r.tracking_id || '',
    barcode: r.barcode,
    program: r.program,
    trackingMode: r.tracking_mode || 'QUANTITY',
    availableQuantity: Number(r.available_quantity ?? 0),
    minStockThreshold: Number(r.min_stock_threshold ?? 10),
    rack: r.rack,
    bin: r.bin,
    storageBox: r.storage_box,
    lastInwardDate: r.last_inward_date,
  }));

  const balances = await findByInventoryRecordIds(records.map((r) => r._id));
  const balanceMap = new Map();
  for (const b of balances) {
    const k = String(b.inventoryRecord);
    if (!balanceMap.has(k)) {
      balanceMap.set(k, { FLA: 0, WIP_PROTO: 0, WIP_VIPRA: 0, WIP_WARRANTY: 0, FG_STORE: 0 });
    }
    balanceMap.get(k)[b.owningTeam] = b.availableQuantity || 0;
  }

  const items = records.map((r) => {
    const b = balanceMap.get(String(r._id)) || {
      FLA: r.availableQuantity || 0,
      WIP_PROTO: 0,
      WIP_VIPRA: 0,
      WIP_WARRANTY: 0,
      FG_STORE: 0,
    };
    return {
      ...r,
      flaCentral: b.FLA,
      wipProto: b.WIP_PROTO,
      wipVipra: b.WIP_VIPRA,
      wipWarranty: b.WIP_WARRANTY,
      fgStore: b.FG_STORE || 0,
      totalConsolidated: b.FLA + b.WIP_PROTO + b.WIP_VIPRA + b.WIP_WARRANTY + (b.FG_STORE || 0),
    };
  });

  return { items, totalItems: Number(countRes.recordset[0]?.cnt || 0) };
};

const findIncomingAssigned = async ({ effectiveTeam = 'ALL', q = '', page = 1, limit = 10 }) => {
  const wb = new SqlWhereBuilder(['ir.active = 1', 'ir.available_quantity > 0']);
  if (effectiveTeam && effectiveTeam !== 'ALL') {
    wb.addClause('ir.destination_team = @destTeam', {
      destTeam: { type: sql.NVarChar(32), value: effectiveTeam },
    });
  } else {
    wb.addClause(`ir.destination_team IN (N'WIP_PROTO', N'WIP_VIPRA', N'WIP_WARRANTY')`);
  }
  if (q && q.trim()) {
    wb.addLikeSearch(['ir.part_number', 'ir.mpn', 'ir.tracking_id', 'ir.barcode', 'ir.po_number'], q);
  }
  const offset = (page - 1) * limit;
  const [res, countRes] = await Promise.all([
    executeQuery(
      `SELECT ir.*, u.name AS created_by_name, u.role AS created_by_role, u.team AS created_by_team
       FROM dbo.InventoryRecords ir
       LEFT JOIN dbo.Users u ON u.id = ir.created_by
       ${wb.toSql()}
       ORDER BY ir.created_at DESC, ir.id DESC
       OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
      {
        ...wb.params,
        offset: { type: sql.Int, value: offset },
        limit: { type: sql.Int, value: limit },
      }
    ),
    executeQuery(`SELECT COUNT(1) AS cnt FROM dbo.InventoryRecords ir ${wb.toSql()}`, wb.params),
  ]);
  return {
    items: res.recordset.map(mapInventoryRecord),
    totalItems: Number(countRes.recordset[0]?.cnt || 0),
  };
};

const findOutwardEligible = async ({ effectiveTeam, q = '', program = 'ALL', page = 1, limit = 10 }) => {
  const offset = (page - 1) * limit;
  if (effectiveTeam === 'FLA') {
    const wb = new SqlWhereBuilder(['ir.active = 1', 'ir.available_quantity > 0']);
    if (program && program !== 'ALL') {
      wb.addClause('ir.program = @program', { program: { type: sql.NVarChar(120), value: program } });
    }
    if (q && q.trim()) {
      wb.addLikeSearch(['ir.part_number', 'ir.mpn', 'ir.tracking_id', 'ir.barcode', 'ir.po_number', 'ir.rack', 'ir.bin'], q);
    }
    const [res, countRes] = await Promise.all([
      executeQuery(
        `SELECT ir.* FROM dbo.InventoryRecords ir ${wb.toSql()} ORDER BY ir.created_at DESC, ir.id DESC OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
        { ...wb.params, offset: { type: sql.Int, value: offset }, limit: { type: sql.Int, value: limit } }
      ),
      executeQuery(`SELECT COUNT(1) AS cnt FROM dbo.InventoryRecords ir ${wb.toSql()}`, wb.params),
    ]);
    const items = res.recordset.map((r) => {
      const mapped = mapInventoryRecord(r);
      return {
        ...mapped,
        inventoryRecordId: mapped._id,
        owningTeam: 'FLA',
        rack: mapped.rack,
        pin: mapped.bin,
        storageBox: mapped.storageBox || `${mapped.rack} / ${mapped.bin}`,
      };
    });
    return { items, totalItems: Number(countRes.recordset[0]?.cnt || 0) };
  }

  const wb = new SqlWhereBuilder([
    'ti.owning_team = @team',
    'ti.active = 1',
    'ti.available_quantity > 0',
    'ir.active = 1',
  ]);
  wb.params.team = { type: sql.NVarChar(32), value: effectiveTeam };
  if (program && program !== 'ALL') {
    wb.addClause('ir.program = @program', { program: { type: sql.NVarChar(120), value: program } });
  }
  if (q && q.trim()) {
    wb.addLikeSearch(['ir.part_number', 'ir.mpn', 'ir.tracking_id', 'ir.barcode', 'ir.po_number'], q);
  }
  const [res, countRes] = await Promise.all([
    executeQuery(
      `SELECT ti.*, ir.part_number AS inv_part_number, ir.mpn AS inv_mpn, ir.tracking_id AS inv_tracking_id,
              ir.barcode AS inv_barcode, ir.program AS inv_program, ir.po_number AS inv_po_number,
              ir.min_stock_threshold AS inv_min_stock_threshold, ir.tracking_mode AS inv_tracking_mode,
              ir.remarks AS inv_remarks
       FROM dbo.TeamInventories ti
       INNER JOIN dbo.InventoryRecords ir ON ir.id = ti.inventory_record_id
       ${wb.toSql()}
       ORDER BY ti.updated_at DESC, ti.id DESC
       OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
      { ...wb.params, offset: { type: sql.Int, value: offset }, limit: { type: sql.Int, value: limit } }
    ),
    executeQuery(
      `SELECT COUNT(1) AS cnt FROM dbo.TeamInventories ti INNER JOIN dbo.InventoryRecords ir ON ir.id = ti.inventory_record_id ${wb.toSql()}`,
      wb.params
    ),
  ]);

  const items = res.recordset.map((r) => ({
    _id: r.inventory_record_id,
    inventoryRecordId: r.inventory_record_id,
    teamBalanceId: r.id,
    owningTeam: r.owning_team,
    partNumber: r.inv_part_number,
    mpn: r.inv_mpn,
    trackingId: r.inv_tracking_id || '',
    barcode: r.inv_barcode,
    program: r.inv_program,
    poNumber: r.inv_po_number || '',
    minStockThreshold: Number(r.inv_min_stock_threshold ?? 10),
    trackingMode: r.inv_tracking_mode || 'QUANTITY',
    remarks: r.inv_remarks || '',
    availableQuantity: Number(r.available_quantity ?? 0),
    rack: r.rack || 'Location Pending',
    pin: r.pin || r.bin || 'Location Pending',
    bin: r.pin || r.bin || 'Location Pending',
    storageBox: r.assigned_location || 'Location Pending',
    locationStatus: r.location_status || 'LOCATION_PENDING',
  }));
  return { items, totalItems: Number(countRes.recordset[0]?.cnt || 0) };
};

const findBalanceByIdPopulated = async (id, tx = null) => {
  if (!isValidUuid(String(id || ''))) return null;
  const res = await executeQuery(
    `${SELECT_BALANCE_POPULATED} WHERE ti.id = @id`,
    { id: { type: sql.UniqueIdentifier, value: String(id).trim() } },
    tx
  );
  if (!res.recordset[0]) return null;
  const hydrated = await hydrateLocationHistories(res.recordset, tx);
  return hydrated[0] || null;
};

const assignBalanceLocationTransactional = async ({
  balanceId,
  rackName,
  pinCode,
  remarks = '',
  wasPending = true,
  fromRack = 'Location Pending',
  fromPin = 'Location Pending',
  inventoryRecordId,
  owningTeam,
  user,
}) => {
  return executeTransaction(async (tx) => {
    const now = new Date();
    const assignedLoc = `${rackName} / ${pinCode}`;

    await executeQuery(
      `UPDATE dbo.TeamInventories
       SET rack = @rack, pin = @pin, bin = @pin, assigned_location = @loc,
           location_status = N'ASSIGNED', location_assigned_at = @now,
           location_assigned_by = @userId, location_assigned_by_name = @userName,
           updated_at = @now
       WHERE id = @id`,
      {
        id: { type: sql.UniqueIdentifier, value: balanceId },
        rack: { type: sql.NVarChar(120), value: rackName },
        pin: { type: sql.NVarChar(120), value: pinCode },
        loc: { type: sql.NVarChar(250), value: assignedLoc },
        userId: { type: sql.UniqueIdentifier, value: user?._id || null },
        userName: { type: sql.NVarChar(150), value: user?.name || '' },
        now: { type: sql.DateTime2(3), value: now },
      },
      tx
    );

    await executeQuery(
      `INSERT INTO dbo.TeamInventoryLocationHistory (
        id, team_inventory_id, action, from_rack, from_pin, to_rack, to_pin, remarks, changed_by, changed_by_name, changed_at
      ) VALUES (
        @hid, @balId, @action, @fromRack, @fromPin, @toRack, @toPin, @remarks, @userId, @userName, @now
      )`,
      {
        hid: { type: sql.UniqueIdentifier, value: newUuid() },
        balId: { type: sql.UniqueIdentifier, value: balanceId },
        action: { type: sql.NVarChar(32), value: wasPending ? 'ASSIGNED' : 'RELOCATED' },
        fromRack: { type: sql.NVarChar(120), value: fromRack },
        fromPin: { type: sql.NVarChar(120), value: fromPin },
        toRack: { type: sql.NVarChar(120), value: rackName },
        toPin: { type: sql.NVarChar(120), value: pinCode },
        remarks: { type: sql.NVarChar(sql.MAX), value: String(remarks || '').trim() },
        userId: { type: sql.UniqueIdentifier, value: user?._id || null },
        userName: { type: sql.NVarChar(150), value: user?.name || 'System' },
        now: { type: sql.DateTime2(3), value: now },
      },
      tx
    );

    await executeQuery(
      `UPDATE dbo.StockTransactions
       SET destination_balance_id = @balId,
           destination_rack = @rack,
           destination_pin = @pin,
           destination_location_status = N'ASSIGNED',
           updated_at = @now
       WHERE inventory_record_id = @invId
         AND destination_team = @team
         AND type IN (@t1, @t2)`,
      {
        balId: { type: sql.UniqueIdentifier, value: balanceId },
        rack: { type: sql.NVarChar(120), value: rackName },
        pin: { type: sql.NVarChar(120), value: pinCode },
        invId: { type: sql.UniqueIdentifier, value: inventoryRecordId },
        team: { type: sql.NVarChar(32), value: owningTeam },
        t1: { type: sql.NVarChar(32), value: TRANSACTION_TYPES.TRANSFER_IN },
        t2: { type: sql.NVarChar(32), value: TRANSACTION_TYPES.OUTWARD },
        now: { type: sql.DateTime2(3), value: now },
      },
      tx
    );

    return findBalanceByIdPopulated(balanceId, tx);
  });
};

const getOccupancyMaps = async (owningTeam) => {
  const res = await executeQuery(
    `SELECT rack, pin, available_quantity
     FROM dbo.TeamInventories
     WHERE owning_team = @team AND active = 1 AND available_quantity > 0 AND location_status = N'ASSIGNED'`,
    { team: { type: sql.NVarChar(32), value: owningTeam } }
  );

  const rackCounts = new Map();
  const pinCounts = new Map();
  for (const b of res.recordset) {
    const rKey = (b.rack || '').trim().toUpperCase();
    const pKey = (b.pin || '').trim().toUpperCase();
    if (!rKey || rKey === 'LOCATION PENDING') continue;
    rackCounts.set(rKey, (rackCounts.get(rKey) || 0) + 1);
    if (pKey && pKey !== 'LOCATION PENDING') {
      const combo = `${rKey}::${pKey}`;
      pinCounts.set(combo, (pinCounts.get(combo) || 0) + 1);
    }
  }
  return { rackCounts, pinCounts };
};

const getWipDashboardInventoryStats = async (role) => {
  const res = await executeQuery(
    `SELECT
       ISNULL(SUM(available_quantity), 0) AS total_units,
       ISNULL(SUM(CASE WHEN available_quantity > 0 THEN 1 ELSE 0 END), 0) AS sku_count
     FROM dbo.TeamInventories
     WHERE owning_team = @role AND active = 1`,
    { role: { type: sql.NVarChar(32), value: role } }
  );
  const row = res.recordset[0] || {};
  return {
    myInventoryTotal: Number(row.total_units || 0),
    myInventorySkus: Number(row.sku_count || 0),
  };
};

module.exports = {
  getTeamInventoryTotals,
  findByInventoryRecordIds,
  findBalancesByTeam,
  findTeamInventory,
  findConsolidatedInventory,
  findIncomingAssigned,
  findOutwardEligible,
  findBalanceByIdPopulated,
  assignBalanceLocationTransactional,
  getOccupancyMaps,
  getWipDashboardInventoryStats,
};
