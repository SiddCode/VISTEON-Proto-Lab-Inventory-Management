const { sql, newUuid, executeQuery, executeTransaction } = require('../config/db');
const settingsRepository = require('../repositories/settingsRepository');
const teamLocationRepository = require('../repositories/teamLocationRepository');
const { TRANSACTION_TYPES, PROTO_RACKS, FIXED_ADDITIONAL_FLA_RACKS, PREDEFINED_PROGRAMS } = require('../config/constants');

const DEFAULT_TEAM_STORAGE_CONFIG = {
  FLA: [
    { name: 'Rack A', pins: ['BIN-01', 'BIN-02', 'BIN-03', 'BIN-10', 'A-01', 'A-02'] },
    { name: 'Rack B', pins: ['BIN-01', 'BIN-02', 'BIN-03', 'B-01', 'B-02'] },
    { name: 'Rack C', pins: ['BIN-01', 'BIN-02', 'BIN-03', 'C-01', 'C-02'] },
    { name: 'Rack D', pins: ['BIN-01', 'BIN-02', 'BIN-03', 'D-01', 'D-02'] },
    ...FIXED_ADDITIONAL_FLA_RACKS.map((name) => ({ name, pins: ['BIN-01', 'BIN-02', 'BIN-03'] })),
  ],
  WIP_PROTO: PROTO_RACKS.map((r) => ({ name: r.name, pins: r.bins })),
  WIP_VIPRA: [
    { name: 'VIPRA-RACK-1', pins: ['VR1-P01', 'VR1-P02', 'VR1-P03'] },
    { name: 'VIPRA-CAB-A', pins: ['VCA-P01', 'VCA-P02'] },
  ],
  WIP_WARRANTY: [
    { name: 'WARRANTY-BAY-1', pins: ['WB1-P01', 'WB1-P02', 'WB1-P03'] },
    { name: 'WARRANTY-SHELF-A', pins: ['WSA-P01', 'WSA-P02'] },
  ],
};

/**
 * Safely ensures in SQL Server:
 * 1) Each team (FLA, WIP_PROTO, WIP_VIPRA, WIP_WARRANTY) has independent starter Racks & Pins if none exist yet.
 * 2) Every active InventoryRecord has an FLA TeamInventory balance.
 * 3) Existing FLA balances have pin/locationStatus populated and legacy unassigned WIP balances cleanly mark Location Pending.
 * 4) InventoryRecord.last_inward_date matches latest actual INWARD StockTransaction timestamp.
 */
const migrateTeamInventoryBalances = async () => {
  // 1. Provision independent default storage locations per team (idempotent: only when count === 0 for that team)
  for (const [teamKey, racks] of Object.entries(DEFAULT_TEAM_STORAGE_CONFIG)) {
    const existingCount = await teamLocationRepository.countRacksByTeam(teamKey);
    if (existingCount === 0) {
      for (const r of racks) {
        await teamLocationRepository.createRackWithPins({
          owningTeam: teamKey,
          name: r.name,
          pins: r.pins,
          active: true,
        });
      }
      console.log(`[Migration] Initialized ${racks.length} independent storage Rack(s) for ${teamKey}.`);
    }
  }

  // 1a. One-time safe provisioning of FG-K/L/M Rack for existing DBs that already had FLA racks
  try {
    const settingsDoc = await settingsRepository.createOrGetSettings({
      companyName: 'VISTEON',
      allowedPrograms: PREDEFINED_PROGRAMS,
      defaultBoxPrefix: 'BOX-',
      lowStockThreshold: 15,
    });
    if (!settingsDoc.flaFixedRacksProvisioned) {
      for (const fixedName of FIXED_ADDITIONAL_FLA_RACKS) {
        const exists = await teamLocationRepository.findRackByTeamAndName('FLA', fixedName.toUpperCase());
        if (!exists) {
          await teamLocationRepository.createRackWithPins({
            owningTeam: 'FLA',
            name: fixedName,
            pins: ['BIN-01', 'BIN-02', 'BIN-03'],
            active: true,
          });
        }
      }
      await settingsRepository.updateSettings({ flaFixedRacksProvisioned: true });
    }
  } catch (flaSeedErr) {
    console.warn('[Migration] FG-K/L/M Rack notice:', flaSeedErr.message);
  }

  // 1b. Safely ensure WIP_PROTO uses the 6 Proto E-J Racks without losing any occupied legacy stock locations
  for (const protoRack of PROTO_RACKS) {
    const existingProtoRack = await teamLocationRepository.findRackByTeamAndName(
      'WIP_PROTO',
      protoRack.name.toUpperCase()
    );
    if (!existingProtoRack) {
      await teamLocationRepository.createRackWithPins({
        owningTeam: 'WIP_PROTO',
        name: protoRack.name,
        pins: protoRack.bins,
        active: true,
      });
    }
  }

  const LEGACY_PROTO_RACK_MAP = {
    'PROTO-RACK-1': 'Proto E Rack',
    'PROTO-RACK-2': 'Proto F Rack',
  };
  for (const [legacyNorm, targetName] of Object.entries(LEGACY_PROTO_RACK_MAP)) {
    const legacyRack = await teamLocationRepository.findRackByTeamAndName('WIP_PROTO', legacyNorm);
    if (!legacyRack) continue;

    await executeTransaction(async (tx) => {
      const balRes = await executeQuery(
        `SELECT id, rack, pin, bin FROM dbo.TeamInventories
         WHERE owning_team = N'WIP_PROTO' AND UPPER(rack) = @legacyNorm AND location_status = N'ASSIGNED'`,
        { legacyNorm: { type: sql.NVarChar(120), value: legacyNorm } },
        tx
      );

      if (balRes.recordset.length > 0) {
        const targetRack = await teamLocationRepository.findRackByTeamAndName(
          'WIP_PROTO',
          targetName.toUpperCase(),
          null,
          tx
        );
        const existingPinSet = new Set((targetRack?.pins || []).map((p) => p.normalizedCode));

        if (targetRack) {
          for (const p of legacyRack.pins || []) {
            if (p?.code && !existingPinSet.has(p.normalizedCode)) {
              await teamLocationRepository.addPinToRack(
                { rackId: targetRack._id, code: p.code, active: p.active !== false },
                tx
              );
              existingPinSet.add(p.normalizedCode);
            }
          }
        }

        const migNow = new Date();
        for (const bal of balRes.recordset) {
          const curBin = bal.pin || bal.bin || 'BIN-01';
          if (targetRack && curBin && curBin !== 'Location Pending' && !existingPinSet.has(curBin.toUpperCase())) {
            await teamLocationRepository.addPinToRack(
              { rackId: targetRack._id, code: curBin, active: true },
              tx
            );
            existingPinSet.add(curBin.toUpperCase());
          }
          await executeQuery(
            `UPDATE dbo.TeamInventories
             SET rack = @targetName, assigned_location = @loc, updated_at = @now
             WHERE id = @balId`,
            {
              balId: { type: sql.UniqueIdentifier, value: bal.id },
              targetName: { type: sql.NVarChar(120), value: targetName },
              loc: { type: sql.NVarChar(250), value: `${targetName} / ${curBin}` },
              now: { type: sql.DateTime2(3), value: migNow },
            },
            tx
          );
          await executeQuery(
            `INSERT INTO dbo.TeamInventoryLocationHistory (
              id, team_inventory_id, action, from_rack, from_pin, to_rack, to_pin, remarks, changed_by_name, changed_at
            ) VALUES (
              @hid, @balId, N'RACK_RENAMED', @fromRack, @pin, @toRack, @pin, @rem, N'System Migration', @now
            )`,
            {
              hid: { type: sql.UniqueIdentifier, value: newUuid() },
              balId: { type: sql.UniqueIdentifier, value: bal.id },
              fromRack: { type: sql.NVarChar(120), value: bal.rack },
              toRack: { type: sql.NVarChar(120), value: targetName },
              pin: { type: sql.NVarChar(120), value: curBin },
              rem: {
                type: sql.NVarChar(sql.MAX),
                value: `Safely migrated legacy PROTO rack '${bal.rack}' to '${targetName}'`,
              },
              now: { type: sql.DateTime2(3), value: migNow },
            },
            tx
          );
        }

        await executeQuery(
          `UPDATE dbo.StockTransactions
           SET destination_rack = @targetName
           WHERE destination_team = N'WIP_PROTO' AND UPPER(destination_rack) = @legacyNorm`,
          {
            targetName: { type: sql.NVarChar(120), value: targetName },
            legacyNorm: { type: sql.NVarChar(120), value: legacyNorm },
          },
          tx
        );
      }

      await teamLocationRepository.deleteRackById(legacyRack._id, tx);
    });
    console.log(`[Migration] Safely checked/removed obsolete starter rack '${legacyNorm}' from WIP_PROTO.`);
  }

  // 2. Provision missing FLA Central Inventory balances in TeamInventories
  const insertMissingFla = await executeQuery(`
    INSERT INTO dbo.TeamInventories (
      id, inventory_record_id, owning_team, available_quantity, received_quantity,
      assigned_location, rack, pin, bin, location_status, location_assigned_at,
      received_date, active, created_at, updated_at
    )
    SELECT
      NEWID(), ir.id, N'FLA', ir.available_quantity, ir.available_quantity,
      COALESCE(NULLIF(ir.storage_box, N''), CONCAT(COALESCE(NULLIF(ir.rack, N''), N'Rack A'), N' / ', COALESCE(NULLIF(ir.bin, N''), N'BIN-01'))),
      COALESCE(NULLIF(ir.rack, N''), N'Rack A'),
      COALESCE(NULLIF(ir.bin, N''), N'BIN-01'),
      COALESCE(NULLIF(ir.bin, N''), N'BIN-01'),
      N'ASSIGNED',
      COALESCE(ir.last_inward_date, ir.created_at, SYSUTCDATETIME()),
      COALESCE(ir.last_inward_date, ir.created_at, SYSUTCDATETIME()),
      1, SYSUTCDATETIME(), SYSUTCDATETIME()
    FROM dbo.InventoryRecords ir
    WHERE ir.active = 1
      AND NOT EXISTS (
        SELECT 1 FROM dbo.TeamInventories ti
        WHERE ti.inventory_record_id = ir.id AND ti.owning_team = N'FLA'
      )
  `);
  if ((insertMissingFla.rowsAffected?.[0] || 0) > 0) {
    console.log(`[Migration] Provisioned ${insertMissingFla.rowsAffected[0]} FLA Central Inventory balance(s).`);
  }

  // 3. Backfill received_quantity and FLA pin/locationStatus
  await executeQuery(`
    UPDATE dbo.TeamInventories
    SET received_quantity = available_quantity
    WHERE received_quantity = 0 AND available_quantity > 0
  `);

  await executeQuery(`
    UPDATE dbo.TeamInventories
    SET pin = CASE WHEN bin <> N'' AND bin <> N'Location Pending' THEN bin ELSE N'BIN-01' END,
        location_status = N'ASSIGNED'
    WHERE owning_team = N'FLA'
      AND (pin = N'' OR pin = N'Location Pending' OR location_status IS NULL OR location_status = N'')
  `);

  // 4. Normalize legacy placeholder WIP rack names -> Location Pending
  await executeQuery(`
    UPDATE dbo.TeamInventories
    SET rack = N'Location Pending',
        pin = N'Location Pending',
        bin = N'Location Pending',
        assigned_location = N'Location Pending',
        location_status = N'LOCATION_PENDING'
    WHERE owning_team IN (N'WIP_PROTO', N'WIP_VIPRA', N'WIP_WARRANTY')
      AND (
        rack IN (N'WIP_PROTO', N'WIP_VIPRA', N'WIP_WARRANTY', N'')
        OR rack IS NULL
        OR assigned_location LIKE N'%Inventory Storage'
      )
  `);

  // 5. Sync InventoryRecords.last_inward_date & FLA TeamInventories.received_date from latest INWARD txn
  await executeQuery(
    `WITH LatestInward AS (
       SELECT inventory_record_id, MAX(transaction_date) AS max_dt
       FROM dbo.StockTransactions
       WHERE type = @inwardType AND inventory_record_id IS NOT NULL
       GROUP BY inventory_record_id
     )
     UPDATE ir
     SET ir.last_inward_date = CASE WHEN li.max_dt > ir.last_inward_date THEN li.max_dt ELSE ir.last_inward_date END
     FROM dbo.InventoryRecords ir
     INNER JOIN LatestInward li ON li.inventory_record_id = ir.id
     WHERE ir.active = 1`,
    { inwardType: { type: sql.NVarChar(32), value: TRANSACTION_TYPES.INWARD } }
  );
};

module.exports = migrateTeamInventoryBalances;
