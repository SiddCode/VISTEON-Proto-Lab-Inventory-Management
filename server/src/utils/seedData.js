const { sql, newUuid, executeQuery, executeTransaction } = require('../config/db');
const { initializeMssqlSchema } = require('../db/initSchema');
const userRepository = require('../repositories/userRepository');
const settingsRepository = require('../repositories/settingsRepository');
const inventoryRepository = require('../repositories/inventoryRepository');
const { PREDEFINED_PROGRAMS, TRANSACTION_TYPES } = require('../config/constants');
const migrateAndEnsureFixedAccounts = require('./migrateTeams');
const migrateTeamInventoryBalances = require('./migrateTeamInventory');

/**
 * Purges operational tables ONLY when explicit `forceReset: true` is passed via CLI `--reset` or ADMIN `?reset=true`.
 * Preserves dbo.Roles and dbo.Teams reference rows.
 */
const purgeAllOperationalData = async () => {
  await executeTransaction(async (tx) => {
    const deleteOrder = [
      'dbo.Notifications',
      'dbo.ComponentRequestIssueHistory',
      'dbo.ComponentRequestItems',
      'dbo.ComponentRequests',
      'dbo.StockTransactions',
      'dbo.TeamInventoryLocationHistory',
      'dbo.TeamInventories',
      'dbo.BarcodeRecords',
      'dbo.InventoryRecords',
      'dbo.PurchaseOrders',
      'dbo.Suppliers',
      'dbo.Programs',
      'dbo.TeamStoragePins',
      'dbo.TeamStorageRacks',
      'dbo.AuditLogs',
      'dbo.Settings',
      'dbo.Users',
    ];
    for (const tbl of deleteOrder) {
      await executeQuery(`DELETE FROM ${tbl}`, {}, tx);
    }
  });
};

const seedDatabase = async ({ forceReset = false } = {}) => {
  console.log(`[Seed] Starting VISTEON SQL Server Database Initialization (forceReset: ${forceReset})...`);

  // Ensure relational tables & indexes exist idempotently before seeding
  await initializeMssqlSchema({ createDbIfMissing: false });

  if (forceReset) {
    console.log('[Seed] Force reset active: purging operational tables...');
    await purgeAllOperationalData();
  }

  // 1. Ensure Default Settings exist idempotently
  await settingsRepository.createOrGetSettings({
    companyName: 'VISTEON',
    companyLogo: '',
    allowedPrograms: PREDEFINED_PROGRAMS,
    defaultBoxPrefix: 'BOX-',
    lowStockThreshold: 15,
  });

  // 2. Migrate & Ensure the 5 Fixed Team Accounts exist idempotently without overwriting existing data
  await migrateAndEnsureFixedAccounts();
  const fixedUsers = await userRepository.findFixedUsers(['ADMIN', 'FLA']);
  const adminUser = fixedUsers.find((u) => u.accountKey === 'ADMIN');
  const flaUser = fixedUsers.find((u) => u.accountKey === 'FLA');

  // 3. Check if inventory records already exist
  const existingPartsCount = await inventoryRepository.countAllRecords();
  if (existingPartsCount > 0 && !forceReset) {
    await migrateTeamInventoryBalances();
    console.log(
      `[Seed] Database already contains ${existingPartsCount} inventory record(s). Preserving existing inventory & transactions (idempotent).`
    );
    return;
  }

  // 4. Create Starter Automotive Inventory Records (Initial Seeding Only)
  const sampleParts = [
    {
      partNumber: 'VP-IC-8200-RN',
      mpn: '24810-7294R',
      trackingId: 'TRK-RN-9021',
      barcode: 'VIS-BC-109021',
      program: 'Renault Nissan',
      availableQuantity: 42,
      minStockThreshold: 20,
      rack: 'Rack A',
      bin: 'BIN-01',
      remarks: 'Digital Cluster Module for CMF-A+ platform',
      daysAgo: 10,
    },
    {
      partNumber: 'VP-DHU-1025-MH',
      mpn: '0403BA0181N',
      trackingId: 'TRK-MH-4011',
      barcode: 'VIS-BC-104011',
      program: 'Mahindra',
      availableQuantity: 28,
      minStockThreshold: 15,
      rack: 'Rack B',
      bin: 'BIN-01',
      remarks: '10.25 inch HD Infotainment Head Unit',
      daysAgo: 8,
    },
    {
      partNumber: 'VP-ECU-920-SK',
      mpn: '5E3920790A',
      trackingId: 'TRK-SK-1102',
      barcode: 'VIS-BC-101102',
      program: 'Skoda',
      availableQuantity: 18,
      minStockThreshold: 25,
      rack: 'Rack B',
      bin: 'BIN-02',
      remarks: 'Cockpit Electronic Controller Unit',
      daysAgo: 12,
    },
    {
      partNumber: 'VP-TCG-4409-TT',
      mpn: '542454409901',
      trackingId: 'TRK-TT-5501',
      barcode: 'VIS-BC-105501',
      program: 'Tata',
      availableQuantity: 65,
      minStockThreshold: 30,
      rack: 'Rack C',
      bin: 'BIN-01',
      remarks: 'Telematics Connectivity Gateway Module',
      daysAgo: 6,
    },
    {
      partNumber: 'VP-TFT-700-TV',
      mpn: 'N9220010',
      trackingId: 'TRK-TV-7080',
      barcode: 'VIS-BC-107080',
      program: 'TVS',
      availableQuantity: 80,
      minStockThreshold: 25,
      rack: 'Rack C',
      bin: 'BIN-02',
      remarks: '7-inch Bluetooth SmartXonnect TFT Cluster',
      daysAgo: 14,
    },
    {
      partNumber: 'VP-TRP-202-RE',
      mpn: 'RAC00123/A',
      trackingId: 'TRK-RE-2022',
      barcode: 'VIS-BC-102022',
      program: 'Royal Enfield',
      availableQuantity: 55,
      minStockThreshold: 20,
      rack: 'Rack D',
      bin: 'BIN-01',
      remarks: 'Turn-by-turn Tripper Navigation Pod',
      daysAgo: 5,
    },
    {
      partNumber: 'VP-ADI-3910-HN',
      mpn: '39100-TG1-T01',
      trackingId: 'TRK-HN-3309',
      barcode: 'VIS-BC-103309',
      program: 'Honda',
      availableQuantity: 36,
      minStockThreshold: 15,
      rack: 'Rack D',
      bin: 'BIN-02',
      remarks: 'Audio Display Interface Controller',
      daysAgo: 9,
    },
    {
      partNumber: 'VP-SPP-68T0-MS',
      mpn: '39101M68T00',
      trackingId: 'TRK-MS-6012',
      barcode: 'VIS-BC-106012',
      program: 'Maruti Suzuki',
      availableQuantity: 92,
      minStockThreshold: 40,
      rack: 'Rack A',
      bin: 'BIN-02',
      remarks: 'SmartPlay Pro Audio & Telematics Controller',
      daysAgo: 4,
    },
    {
      partNumber: 'VP-TCU-9831-PS',
      mpn: '9831245680',
      trackingId: 'TRK-PS-8820',
      barcode: 'VIS-BC-108820',
      program: 'PSA',
      availableQuantity: 30,
      minStockThreshold: 10,
      rack: 'Rack B',
      bin: 'BIN-03',
      remarks: 'e-CMP Telematics Controller Unit',
      daysAgo: 7,
    },
    {
      partNumber: 'VP-HUD-500-TT',
      mpn: '542454508822',
      trackingId: 'TRK-TT-8833',
      barcode: 'VIS-BC-108833',
      program: 'Tata',
      availableQuantity: 6,
      minStockThreshold: 15,
      rack: 'Rack A',
      bin: 'BIN-03',
      remarks: 'Color Heads-Up Display Optical Unit',
      daysAgo: 15,
    },
  ];

  const createdParts = [];
  for (const p of sampleParts) {
    const inwardDate = new Date();
    inwardDate.setDate(inwardDate.getDate() - p.daysAgo);
    const combinedLoc = `${p.rack} / ${p.bin}`;
    const inwardTxnId = `TXN-INW-${Date.now().toString().slice(-6)}-${Math.floor(1000 + Math.random() * 9000)}`;

    const part = await inventoryRepository.createInventoryPartTransactional({
      partData: {
        partNumber: p.partNumber,
        mpn: p.mpn,
        trackingId: p.trackingId,
        barcode: p.barcode,
        program: p.program,
        trackingMode: 'QUANTITY',
        availableQuantity: p.availableQuantity,
        minStockThreshold: p.minStockThreshold,
        rack: p.rack,
        bin: p.bin,
        storageBox: combinedLoc,
        remarks: p.remarks,
        lastInwardDate: inwardDate,
      },
      user: adminUser,
      inwardTxnId,
      inwardReference: `PO-VISTEON-${Math.floor(10000 + Math.random() * 90000)}`,
      inwardRemarks: 'Initial Batch Receiving from Manufacturing Plant',
    });

    createdParts.push(part);
  }

  // 5. Create Sample Outward Transactions (for telemetry baseline)
  const outwardMocks = [
    { partIndex: 0, quantity: 8, recipient: 'Assembly Line 2 - Instrument Panel Station', ref: 'WO-RN-2026-041', daysAgo: 3, remarks: 'Daily production issue for shift A' },
    { partIndex: 1, quantity: 5, recipient: 'QA & Testing Lab 4', ref: 'QA-MH-ENV-882', daysAgo: 2, remarks: 'Environmental vibration and thermal testing batch' },
    { partIndex: 3, quantity: 12, recipient: 'Assembly Line 1 - EV Dashboard Integration', ref: 'WO-TT-EV-901', daysAgo: 1, remarks: 'Nexon EV instrument assembly run' },
    { partIndex: 4, quantity: 20, recipient: 'Sub-Assembly Cell 3', ref: 'WO-TV-RR310-09', daysAgo: 2, remarks: 'Cluster firmware flashing and harness fitting' },
    { partIndex: 7, quantity: 15, recipient: 'Final Dispatch Bay 2', ref: 'DISP-MS-8812', daysAgo: 0, remarks: 'Dispatched to OEM plant Gurugram' },
    { partIndex: 9, quantity: 7, recipient: 'Pre-Delivery Inspection Bay', ref: 'WO-TT-HUD-334', daysAgo: 1, remarks: 'Harrier/Safari flagship cockpit fitment' },
  ];

  const actor = flaUser || adminUser;
  for (const out of outwardMocks) {
    const targetPart = createdParts[out.partIndex];
    const outDate = new Date();
    outDate.setDate(outDate.getDate() - out.daysAgo);
    outDate.setHours(9 + Math.floor(Math.random() * 8), Math.floor(Math.random() * 59));
    const txnId = `TXN-OUT-${Date.now().toString().slice(-6)}-${Math.floor(1000 + Math.random() * 9000)}`;

    await executeQuery(
      `INSERT INTO dbo.StockTransactions (
        id, transaction_id, type, inventory_record_id, part_number, mpn, tracking_id, barcode,
        program, rack, bin, storage_box, quantity, transaction_date, source_team,
        recipient, reference_number, remarks, processed_by, processed_by_name, created_at, updated_at
      ) VALUES (
        @id, @txnId, @type, @invId, @partNumber, @mpn, @trackingId, @barcode,
        @program, @rack, @bin, @box, @qty, @txDate, N'FLA',
        @recipient, @refNum, @remarks, @procBy, @procName, @now, @now
      )`,
      {
        id: { type: sql.UniqueIdentifier, value: newUuid() },
        txnId: { type: sql.NVarChar(100), value: txnId },
        type: { type: sql.NVarChar(32), value: TRANSACTION_TYPES.OUTWARD },
        invId: { type: sql.UniqueIdentifier, value: targetPart._id },
        partNumber: { type: sql.NVarChar(120), value: targetPart.partNumber },
        mpn: { type: sql.NVarChar(120), value: targetPart.mpn },
        trackingId: { type: sql.NVarChar(120), value: targetPart.trackingId || '' },
        barcode: { type: sql.NVarChar(120), value: targetPart.barcode || '' },
        program: { type: sql.NVarChar(120), value: targetPart.program },
        rack: { type: sql.NVarChar(120), value: targetPart.rack },
        bin: { type: sql.NVarChar(120), value: targetPart.bin },
        box: { type: sql.NVarChar(250), value: targetPart.storageBox },
        qty: { type: sql.Int, value: out.quantity },
        txDate: { type: sql.DateTime2(3), value: outDate },
        recipient: { type: sql.NVarChar(200), value: out.recipient },
        refNum: { type: sql.NVarChar(150), value: out.ref },
        remarks: { type: sql.NVarChar(sql.MAX), value: out.remarks },
        procBy: { type: sql.UniqueIdentifier, value: actor?._id || null },
        procName: { type: sql.NVarChar(150), value: actor?.name || 'FLA Operator' },
        now: { type: sql.DateTime2(3), value: new Date() },
      }
    );
  }

  await migrateTeamInventoryBalances();
  console.log('[Seed] VISTEON SQL Server database successfully seeded!');
};

module.exports = seedDatabase;
