const InventoryRecord = require('../models/InventoryRecord');
const TeamInventory = require('../models/TeamInventory');
const TeamStorageLocation = require('../models/TeamStorageLocation');
const StockTransaction = require('../models/StockTransaction');
const Settings = require('../models/Settings');
const { TRANSACTION_TYPES, PROTO_RACKS, FIXED_ADDITIONAL_FLA_RACKS } = require('../config/constants');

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
 * Safely ensures:
 * 1) Each team (FLA, WIP_PROTO, WIP_VIPRA, WIP_WARRANTY) has independent starter storage Racks & Pins if none exist yet.
 * 2) Every active InventoryRecord has an FLA TeamInventory balance.
 * 3) Existing FLA balances have pin/locationStatus populated and legacy unassigned WIP balances cleanly mark Location Pending.
 */
const migrateTeamInventoryBalances = async () => {
  // 1. Provision independent default storage locations per team (idempotent: only when count === 0 for that team)
  for (const [teamKey, racks] of Object.entries(DEFAULT_TEAM_STORAGE_CONFIG)) {
    const existingCount = await TeamStorageLocation.countDocuments({ owningTeam: teamKey });
    if (existingCount === 0) {
      for (const r of racks) {
        await TeamStorageLocation.create({
          owningTeam: teamKey,
          name: r.name,
          normalizedName: r.name.toUpperCase(),
          pins: r.pins.map((code) => ({
            code,
            normalizedCode: code.toUpperCase(),
            active: true,
          })),
          active: true,
        });
      }
      console.log(`[Migration] Initialized ${racks.length} independent storage Rack(s) for ${teamKey}.`);
    }
  }

  // 1a. One-time safe provisioning of FG-K/L/M Rack for existing DBs that already had FLA racks
  try {
    const settingsDoc = await Settings.findOne();
    if (!settingsDoc || !settingsDoc.flaFixedRacksProvisioned) {
      for (const fixedName of FIXED_ADDITIONAL_FLA_RACKS) {
        const exists = await TeamStorageLocation.findOne({
          owningTeam: 'FLA',
          normalizedName: fixedName.toUpperCase(),
        });
        if (!exists) {
          await TeamStorageLocation.create({
            owningTeam: 'FLA',
            name: fixedName,
            normalizedName: fixedName.toUpperCase(),
            pins: ['BIN-01', 'BIN-02', 'BIN-03'].map((code) => ({
              code,
              normalizedCode: code.toUpperCase(),
              active: true,
            })),
            active: true,
          });
        }
      }
      if (settingsDoc) {
        settingsDoc.flaFixedRacksProvisioned = true;
        await settingsDoc.save();
      } else {
        await Settings.create({ flaFixedRacksProvisioned: true });
      }
    }
  } catch (flaSeedErr) {
    console.warn('[Migration] FG-K/L/M Rack notice:', flaSeedErr.message);
  }

  // 1b. Safely ensure WIP_PROTO uses the 6 Proto E-J Racks without losing any occupied legacy stock locations
  for (const protoRack of PROTO_RACKS) {
    const existingProtoRack = await TeamStorageLocation.findOne({
      owningTeam: 'WIP_PROTO',
      normalizedName: protoRack.name.toUpperCase(),
    });
    if (!existingProtoRack) {
      await TeamStorageLocation.create({
        owningTeam: 'WIP_PROTO',
        name: protoRack.name,
        normalizedName: protoRack.name.toUpperCase(),
        pins: protoRack.bins.map((code) => ({
          code,
          normalizedCode: code.toUpperCase(),
          active: true,
        })),
        active: true,
      });
    }
  }

  const LEGACY_PROTO_RACK_MAP = {
    'PROTO-RACK-1': 'Proto E Rack',
    'PROTO-RACK-2': 'Proto F Rack',
  };
  for (const [legacyNorm, targetName] of Object.entries(LEGACY_PROTO_RACK_MAP)) {
    const legacyDoc = await TeamStorageLocation.findOne({ owningTeam: 'WIP_PROTO', normalizedName: legacyNorm });
    if (!legacyDoc) continue;

    // Safely migrate any balances (occupied or previously assigned) pointing to legacy starter racks
    const affectedBalances = await TeamInventory.find({
      owningTeam: 'WIP_PROTO',
      rack: new RegExp(`^${legacyNorm}$`, 'i'),
      locationStatus: 'ASSIGNED',
    });

    if (affectedBalances.length > 0) {
      const targetDoc = await TeamStorageLocation.findOne({
        owningTeam: 'WIP_PROTO',
        normalizedName: targetName.toUpperCase(),
      });
      const existingPinSet = new Set((targetDoc?.pins || []).map((p) => p.normalizedCode));
      for (const p of legacyDoc.pins || []) {
        if (p?.code && !existingPinSet.has(p.normalizedCode)) {
          targetDoc.pins.push({ code: p.code, normalizedCode: p.normalizedCode, active: p.active !== false });
          existingPinSet.add(p.normalizedCode);
        }
      }
      if (targetDoc) await targetDoc.save();

      const migNow = new Date();
      for (const bal of affectedBalances) {
        const oldRack = bal.rack;
        const curBin = bal.pin || bal.bin || 'BIN-01';
        if (targetDoc && curBin && curBin !== 'Location Pending' && !existingPinSet.has(curBin.toUpperCase())) {
          targetDoc.pins.push({ code: curBin, normalizedCode: curBin.toUpperCase(), active: true });
          existingPinSet.add(curBin.toUpperCase());
          await targetDoc.save();
        }
        bal.rack = targetName;
        bal.assignedLocation = `${targetName} / ${curBin}`;
        bal.locationHistory.push({
          action: 'RACK_RENAMED',
          fromRack: oldRack,
          fromPin: curBin,
          toRack: targetName,
          toPin: curBin,
          remarks: `Safely migrated legacy PROTO rack '${oldRack}' to '${targetName}'`,
          changedByName: 'System Migration',
          changedAt: migNow,
        });
        await bal.save();
      }
      await StockTransaction.updateMany(
        { destinationTeam: 'WIP_PROTO', destinationRack: new RegExp(`^${legacyNorm}$`, 'i') },
        { $set: { destinationRack: targetName } }
      );
      console.log(`[Migration] Safely mapped ${affectedBalances.length} WIP_PROTO balance(s) from ${legacyNorm} to ${targetName}.`);
    }

    await TeamStorageLocation.deleteOne({ _id: legacyDoc._id });
    console.log(`[Migration] Removed obsolete empty starter rack '${legacyNorm}' from WIP_PROTO.`);
  }

  // 2. Provision FLA Central Inventory balances if missing
  const activeRecords = await InventoryRecord.find({ active: true }).lean();
  if (activeRecords.length > 0) {
    const existingFla = await TeamInventory.find({ owningTeam: 'FLA' }, 'inventoryRecord').lean();
    const flaSet = new Set(existingFla.map((b) => String(b.inventoryRecord)));

    const bulkOps = [];
    for (const rec of activeRecords) {
      if (!flaSet.has(String(rec._id))) {
        bulkOps.push({
          updateOne: {
            filter: { inventoryRecord: rec._id, owningTeam: 'FLA' },
            update: {
              $setOnInsert: {
                inventoryRecord: rec._id,
                owningTeam: 'FLA',
                availableQuantity: rec.availableQuantity || 0,
                receivedQuantity: rec.availableQuantity || 0,
                assignedLocation: rec.storageBox || `${rec.rack || 'RACK A'} / ${rec.bin || 'BIN-01'}`,
                rack: rec.rack || 'RACK A',
                pin: rec.bin || 'BIN-01',
                bin: rec.bin || 'BIN-01',
                locationStatus: 'ASSIGNED',
                locationAssignedAt: rec.lastInwardDate || rec.createdAt || new Date(),
                receivedDate: rec.lastInwardDate || rec.createdAt || new Date(),
                active: true,
              },
            },
            upsert: true,
          },
        });
      }
    }

    if (bulkOps.length > 0) {
      await TeamInventory.bulkWrite(bulkOps);
      console.log(`[Migration] Provisioned ${bulkOps.length} FLA Central Inventory balance(s) in TeamInventory.`);
    }
  }

  // 3. Backfill receivedQuantity on any existing TeamInventory docs
  await TeamInventory.updateMany(
    {
      $or: [{ receivedQuantity: { $exists: false } }, { receivedQuantity: 0 }],
      availableQuantity: { $gt: 0 },
    },
    [{ $set: { receivedQuantity: '$availableQuantity' } }]
  );

  // 4. Backfill FLA pin & locationStatus
  await TeamInventory.updateMany(
    {
      owningTeam: 'FLA',
      $or: [{ pin: { $exists: false } }, { pin: '' }, { pin: 'Location Pending' }, { locationStatus: { $exists: false } }],
    },
    [
      {
        $set: {
          pin: { $cond: [{ $and: [{ $ne: ['$bin', ''] }, { $ne: ['$bin', 'Location Pending'] }] }, '$bin', 'BIN-01'] },
          locationStatus: 'ASSIGNED',
        },
      },
    ]
  );

  // 5. Convert legacy auto-copied WIP placeholder locations (where rack === owningTeam or generic storage string) -> Location Pending
  await TeamInventory.updateMany(
    {
      owningTeam: { $in: ['WIP_PROTO', 'WIP_VIPRA', 'WIP_WARRANTY'] },
      $or: [
        { rack: { $in: ['WIP_PROTO', 'WIP_VIPRA', 'WIP_WARRANTY', '', null] } },
        { assignedLocation: /Inventory Storage$/i },
        { locationStatus: { $exists: false } },
      ],
    },
    {
      $set: {
        rack: 'Location Pending',
        pin: 'Location Pending',
        bin: 'Location Pending',
        assignedLocation: 'Location Pending',
        locationStatus: 'LOCATION_PENDING',
      },
    }
  );

  // 6. Sync InventoryRecord.lastInwardDate & FLA TeamInventory.receivedDate from actual INWARD transactions
  const inwardTxs = await StockTransaction.find(
    { type: TRANSACTION_TYPES.INWARD, inventoryRecord: { $ne: null } },
    'inventoryRecord transactionDate createdAt'
  ).lean();

  const latestMap = new Map();
  for (const tx of inwardTxs) {
    const key = String(tx.inventoryRecord);
    const txDate = tx.transactionDate ? new Date(tx.transactionDate) : null;
    const created = tx.createdAt ? new Date(tx.createdAt) : null;
    // Recover real submission time if a date-only input ("YYYY-MM-DD") collapsed transactionDate to 00:00:00.000Z
    let effective = txDate || created;
    if (
      txDate &&
      created &&
      txDate.getUTCHours() === 0 &&
      txDate.getUTCMinutes() === 0 &&
      txDate.getUTCSeconds() === 0 &&
      txDate.getUTCMilliseconds() === 0 &&
      Math.abs(created.getTime() - txDate.getTime()) < 86400000 * 2
    ) {
      effective = created;
    }
    if (effective) {
      const prev = latestMap.get(key);
      if (!prev || effective.getTime() > prev.getTime()) {
        latestMap.set(key, effective);
      }
    }
  }

  if (activeRecords.length > 0) {
    const flaBalances = await TeamInventory.find({ owningTeam: 'FLA', active: true }, 'inventoryRecord receivedDate').lean();
    const flaDateMap = new Map(flaBalances.map((b) => [String(b.inventoryRecord), b.receivedDate]));

    const invOps = [];
    const flaOps = [];
    for (const rec of activeRecords) {
      const txMax = latestMap.get(String(rec._id));
      const txMs = txMax ? txMax.getTime() : 0;
      const cur = rec.lastInwardDate ? new Date(rec.lastInwardDate) : null;
      const curMs = cur ? cur.getTime() : 0;
      const createdMs = rec.createdAt ? new Date(rec.createdAt).getTime() : Date.now();
      const curIsMidnight =
        cur &&
        cur.getUTCHours() === 0 &&
        cur.getUTCMinutes() === 0 &&
        cur.getUTCSeconds() === 0 &&
        cur.getUTCMilliseconds() === 0;
      const targetMs = txMs ? (curIsMidnight ? Math.max(txMs, createdMs) : Math.max(txMs, curMs)) : curMs || createdMs;
      const targetDate = new Date(targetMs);

      if (!cur || Math.abs(targetMs - curMs) > 0) {
        invOps.push({
          updateOne: {
            filter: { _id: rec._id },
            update: { $set: { lastInwardDate: targetDate } },
          },
        });
      }

      const curFlaDate = flaDateMap.get(String(rec._id));
      const curFlaMs = curFlaDate ? new Date(curFlaDate).getTime() : 0;
      if (!curFlaDate || Math.abs(targetMs - curFlaMs) > 0) {
        flaOps.push({
          updateOne: {
            filter: { inventoryRecord: rec._id, owningTeam: 'FLA' },
            update: { $set: { receivedDate: targetDate } },
          },
        });
      }
    }

    if (invOps.length > 0) await InventoryRecord.bulkWrite(invOps);
    if (flaOps.length > 0) await TeamInventory.bulkWrite(flaOps);
  }

  // Safely upgrade legacy non-partial unique index on InventoryRecord.trackingId so multiple empty Tracking IDs are allowed
  try {
    const existingIndexes = await InventoryRecord.collection.indexes();
    const legacyIdx = existingIndexes.find(
      (idx) =>
        idx.name === 'trackingId_1' &&
        idx.unique &&
        (!idx.partialFilterExpression || !idx.partialFilterExpression.trackingId)
    );
    if (legacyIdx) {
      await InventoryRecord.collection.dropIndex('trackingId_1');
      await InventoryRecord.collection.createIndex(
        { trackingId: 1 },
        {
          unique: true,
          partialFilterExpression: { trackingId: { $type: 'string', $gt: '' } },
        }
      );
      console.log('[Migration] Upgraded InventoryRecord.trackingId index to partial unique (allows optional empty Tracking ID).');
    }
  } catch (idxErr) {
    console.warn('[Migration] Index check notice on InventoryRecord.trackingId:', idxErr.message);
  }
};

module.exports = migrateTeamInventoryBalances;
