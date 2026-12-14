const InventoryRecord = require('../models/InventoryRecord');
const TeamInventory = require('../models/TeamInventory');
const TeamStorageLocation = require('../models/TeamStorageLocation');

const DEFAULT_TEAM_STORAGE_CONFIG = {
  FLA: [
    { name: 'Rack A', pins: ['BIN-01', 'BIN-02', 'BIN-03', 'BIN-10', 'A-01', 'A-02'] },
    { name: 'Rack B', pins: ['BIN-01', 'BIN-02', 'BIN-03', 'B-01', 'B-02'] },
    { name: 'Rack C', pins: ['BIN-01', 'BIN-02', 'BIN-03', 'C-01', 'C-02'] },
    { name: 'Rack D', pins: ['BIN-01', 'BIN-02', 'BIN-03', 'D-01', 'D-02'] },
  ],
  WIP_PROTO: [
    { name: 'PROTO-RACK-1', pins: ['PR1-P01', 'PR1-P02', 'PR1-P03'] },
    { name: 'PROTO-RACK-2', pins: ['PR2-P01', 'PR2-P02'] },
  ],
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
};

module.exports = migrateTeamInventoryBalances;
