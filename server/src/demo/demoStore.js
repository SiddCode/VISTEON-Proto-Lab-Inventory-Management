const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const {
  PREDEFINED_PROGRAMS,
  PROTO_RACKS,
  REQUEST_STATUSES,
  TRANSACTION_TYPES,
  INVENTORY_TEAM_LABELS,
} = require('../config/constants');

let demoObjectIdSeq = Math.floor(Math.random() * 0xffffff);
const newObjectId = () => {
  const ts = Math.floor(Date.now() / 1000)
    .toString(16)
    .padStart(8, '0');
  const rand = crypto.randomBytes(5).toString('hex');
  demoObjectIdSeq = (demoObjectIdSeq + 1) & 0xffffff;
  return `${ts}${rand}${demoObjectIdSeq.toString(16).padStart(6, '0')}`;
};

const DEMO_ACCOUNT_DEFINITIONS = [
  {
    accountKey: 'ADMIN',
    role: 'ADMIN',
    team: 'ADMIN',
    name: 'Visteon System Administrator',
    email: process.env.DEMO_ADMIN_EMAIL || 'admin@visteon.com',
    passwordEnvVar: 'DEMO_ADMIN_PASSWORD',
  },
  {
    accountKey: 'FLA',
    role: 'FLA',
    team: 'FLA',
    name: 'FLA Inventory Receiving Team',
    email: process.env.DEMO_FLA_EMAIL || 'fla@visteon.com',
    passwordEnvVar: 'DEMO_FLA_PASSWORD',
  },
  {
    accountKey: 'WIP_PROTO',
    role: 'WIP_PROTO',
    team: 'WIP PROTO',
    name: 'WIP PROTO Team',
    email: process.env.DEMO_PROTO_EMAIL || 'wip.proto@visteon.com',
    passwordEnvVar: 'DEMO_PROTO_PASSWORD',
  },
  {
    accountKey: 'WIP_VIPRA',
    role: 'WIP_VIPRA',
    team: 'WIP VIPRA',
    name: 'WIP VIPRA Team',
    email: process.env.DEMO_VIPRA_EMAIL || 'wip.vipra@visteon.com',
    passwordEnvVar: 'DEMO_VIPRA_PASSWORD',
  },
  {
    accountKey: 'WIP_WARRANTY',
    role: 'WIP_WARRANTY',
    team: 'WIP WARRANTY',
    name: 'WIP WARRANTY Team',
    email: process.env.DEMO_WARRANTY_EMAIL || 'wip.warranty@visteon.com',
    passwordEnvVar: 'DEMO_WARRANTY_PASSWORD',
  },
];

const MIN_DEMO_PASSWORD_LENGTH = 8;

/**
 * Validates and resolves all five required DEMO password environment variables.
 * Throws explicitly identifying ONLY the missing/invalid variable name (never its value).
 */
const getValidatedDemoCredentials = () =>
  DEMO_ACCOUNT_DEFINITIONS.map((def) => {
    const raw = process.env[def.passwordEnvVar];
    const password = typeof raw === 'string' ? raw.trim() : '';
    if (!password || password.length < MIN_DEMO_PASSWORD_LENGTH) {
      throw new Error(
        `FATAL: Missing or invalid ${def.passwordEnvVar} environment variable for DEMO mode (minimum ${MIN_DEMO_PASSWORD_LENGTH} non-whitespace characters required).`
      );
    }
    return {
      ...def,
      password,
    };
  });

const state = {
  initializedAt: null,
  lastResetAt: null,
  users: [],
  settings: null,
  inventoryRecords: [],
  teamLocations: [],
  teamInventories: [],
  requests: [],
  transactions: [],
  notifications: [],
  activeIssueLocks: new Set(),
};

const createInitialDemoData = () => {
  const demoCredentials = getValidatedDemoCredentials();
  const now = new Date();
  const hoursAgo = (h) => new Date(now.getTime() - h * 3600 * 1000);
  const daysAgo = (d) => new Date(now.getTime() - d * 86400 * 1000);
  const daysAhead = (d) => new Date(now.getTime() + d * 86400 * 1000);

  // 1. 5 Fixed Demo Users (hashed with bcryptjs, stable deterministic IDs across demo resets)
  const users = demoCredentials.map((cred, idx) => ({
    _id: `de000000000000000000000${idx + 1}`,
    accountKey: cred.accountKey,
    name: cred.name,
    email: cred.email.toLowerCase(),
    password: bcrypt.hashSync(cred.password, 8),
    role: cred.role,
    team: cred.team,
    active: true,
    createdAt: daysAgo(15),
    updatedAt: now,
  }));

  const userByRole = Object.fromEntries(users.map((u) => [u.role, u]));

  // 2. Settings
  const settings = {
    _id: newObjectId(),
    companyName: 'VISTEON',
    companyLogo: '',
    allowedPrograms: [...PREDEFINED_PROGRAMS],
    defaultBoxPrefix: 'BIN-',
    lowStockThreshold: 15,
    updatedAt: now,
  };

  // 3. Independent Team Storage Configurations (Rack & Pin per team)
  const makePins = (codes) =>
    codes.map((code) => ({
      _id: newObjectId(),
      code,
      normalizedCode: code.toUpperCase(),
      active: true,
      createdAt: daysAgo(10),
      updatedAt: daysAgo(10),
    }));

  const teamLocations = [
    // FLA Central Inventory
    { _id: newObjectId(), owningTeam: 'FLA', name: 'Rack A', normalizedName: 'RACK A', active: true, pins: makePins(['BIN-01', 'BIN-02', 'BIN-10', 'A-01']), createdAt: daysAgo(10), updatedAt: daysAgo(10) },
    { _id: newObjectId(), owningTeam: 'FLA', name: 'Rack B', normalizedName: 'RACK B', active: true, pins: makePins(['BIN-01', 'BIN-02', 'B-01']), createdAt: daysAgo(10), updatedAt: daysAgo(10) },
    { _id: newObjectId(), owningTeam: 'FLA', name: 'Rack C', normalizedName: 'RACK C', active: true, pins: makePins(['BIN-01', 'BIN-02', 'C-01']), createdAt: daysAgo(10), updatedAt: daysAgo(10) },
    { _id: newObjectId(), owningTeam: 'FLA', name: 'Rack D', normalizedName: 'RACK D', active: true, pins: makePins(['BIN-01', 'BIN-02', 'D-01']), createdAt: daysAgo(10), updatedAt: daysAgo(10) },
    { _id: newObjectId(), owningTeam: 'FLA', name: 'FG-K Rack', normalizedName: 'FG-K RACK', active: true, pins: makePins(['BIN-01', 'BIN-02', 'BIN-03']), createdAt: daysAgo(10), updatedAt: daysAgo(10) },
    { _id: newObjectId(), owningTeam: 'FLA', name: 'FG-L Rack', normalizedName: 'FG-L RACK', active: true, pins: makePins(['BIN-01', 'BIN-02', 'BIN-03']), createdAt: daysAgo(10), updatedAt: daysAgo(10) },
    { _id: newObjectId(), owningTeam: 'FLA', name: 'FG-M Rack', normalizedName: 'FG-M RACK', active: true, pins: makePins(['BIN-01', 'BIN-02', 'BIN-03']), createdAt: daysAgo(10), updatedAt: daysAgo(10) },
    // WIP PROTO Independent Racks (Proto E Rack .. Proto J Rack)
    ...PROTO_RACKS.map((r) => ({
      _id: newObjectId(),
      owningTeam: 'WIP_PROTO',
      name: r.name,
      normalizedName: r.name.toUpperCase(),
      active: true,
      pins: makePins(r.bins),
      createdAt: daysAgo(10),
      updatedAt: daysAgo(10),
    })),
    // WIP VIPRA Independent Racks
    { _id: newObjectId(), owningTeam: 'WIP_VIPRA', name: 'VIPRA-RACK-1', normalizedName: 'VIPRA-RACK-1', active: true, pins: makePins(['VR1-P01', 'VR1-P02', 'VR1-P03']), createdAt: daysAgo(10), updatedAt: daysAgo(10) },
    { _id: newObjectId(), owningTeam: 'WIP_VIPRA', name: 'VIPRA-CAB-A', normalizedName: 'VIPRA-CAB-A', active: true, pins: makePins(['VCA-P01', 'VCA-P02']), createdAt: daysAgo(10), updatedAt: daysAgo(10) },
    // WIP WARRANTY Independent Racks
    { _id: newObjectId(), owningTeam: 'WIP_WARRANTY', name: 'WARRANTY-BAY-1', normalizedName: 'WARRANTY-BAY-1', active: true, pins: makePins(['WB1-P01', 'WB1-P02', 'WB1-P03']), createdAt: daysAgo(10), updatedAt: daysAgo(10) },
    { _id: newObjectId(), owningTeam: 'WIP_WARRANTY', name: 'WARRANTY-SHELF-A', normalizedName: 'WARRANTY-SHELF-A', active: true, pins: makePins(['WSA-P01', 'WSA-P02']), createdAt: daysAgo(10), updatedAt: daysAgo(10) },
  ];

  // 4. Master FLA Central Inventory Components
  const rawParts = [
    { partNumber: 'ABC123', mpn: 'MPN-ABC123', trackingId: 'TRK-VTS-101', barcode: 'VIS-BC-101101', program: 'Skoda', availableQuantity: 150, minStockThreshold: 25, rack: 'RACK A', bin: 'BIN-01', remarks: 'Cockpit SoC Controller Module', days: 9 },
    { partNumber: 'XYZ456', mpn: 'MPN-XYZ456', trackingId: 'TRK-VTS-102', barcode: 'VIS-BC-101102', program: 'Tata', availableQuantity: 80, minStockThreshold: 30, rack: 'RACK A', bin: 'BIN-02', remarks: 'Telematics Connectivity Gateway', days: 8 },
    { partNumber: 'PQR789', mpn: 'MPN-PQR789', trackingId: 'TRK-VTS-103', barcode: 'VIS-BC-101103', program: 'Mahindra', availableQuantity: 50, minStockThreshold: 20, rack: 'RACK B', bin: 'BIN-01', remarks: '10.25in HD Display Driver IC', days: 7 },
    { partNumber: 'VP-IC-8200-RN', mpn: '24810-7294R', trackingId: 'TRK-RN-9021', barcode: 'VIS-BC-109021', program: 'Renault Nissan', availableQuantity: 64, minStockThreshold: 20, rack: 'RACK B', bin: 'BIN-02', remarks: 'Digital Cluster Assembly', days: 6 },
    { partNumber: 'VP-ECU-920-SK', mpn: '5E3920790A', trackingId: 'TRK-SK-1102', barcode: 'VIS-BC-102202', program: 'Skoda', availableQuantity: 18, minStockThreshold: 25, rack: 'RACK C', bin: 'BIN-01', remarks: 'Low-stock threshold alert part (18 <= 25)', days: 5 },
    { partNumber: 'VP-TFT-700-TV', mpn: 'N9220010', trackingId: 'TRK-TV-7080', barcode: 'VIS-BC-107080', program: 'TVS', availableQuantity: 90, minStockThreshold: 20, rack: 'RACK C', bin: 'BIN-02', remarks: '7-inch TFT Cluster PCBA', days: 4 },
    { partNumber: 'VP-ADI-3910-HN', mpn: '39100-TG1-T01', trackingId: 'TRK-HN-3309', barcode: 'VIS-BC-103309', program: 'Honda', availableQuantity: 45, minStockThreshold: 15, rack: 'RACK D', bin: 'BIN-01', remarks: 'Audio Display Interface Board', days: 3 },
    { partNumber: 'VP-HUD-500-TT', mpn: '542454508822', trackingId: 'TRK-TT-8833', barcode: 'VIS-BC-108833', program: 'Tata', availableQuantity: 0, minStockThreshold: 10, rack: 'RACK D', bin: 'BIN-02', remarks: 'Out-of-stock validation unit', days: 11 },
  ];

  const inventoryRecords = rawParts.map((p) => ({
    _id: newObjectId(),
    partNumber: p.partNumber,
    mpn: p.mpn,
    trackingId: p.trackingId,
    barcode: p.barcode,
    program: p.program,
    destinationTeam: p.destinationTeam || '',
    destinationTeamLabel: p.destinationTeamLabel || '',
    trackingMode: 'QUANTITY',
    availableQuantity: p.availableQuantity,
    minStockThreshold: p.minStockThreshold,
    rack: p.rack,
    bin: p.bin,
    storageBox: `${p.rack} / ${p.bin}`,
    remarks: p.remarks,
    lastInwardDate: daysAgo(p.days),
    active: true,
    createdBy: userByRole.FLA._id,
    updatedBy: userByRole.FLA._id,
    createdAt: daysAgo(p.days),
    updatedAt: daysAgo(p.days),
  }));

  const partMap = Object.fromEntries(inventoryRecords.map((r) => [r.partNumber, r]));

  // 5. TeamInventory Balances (FLA Central + WIP PROTO + WIP VIPRA + WIP WARRANTY)
  const teamInventories = inventoryRecords.map((rec) => ({
    _id: newObjectId(),
    inventoryRecord: rec._id,
    owningTeam: 'FLA',
    availableQuantity: rec.availableQuantity,
    receivedQuantity: rec.availableQuantity,
    lastRequestId: '',
    lastTransferId: '',
    assignedLocation: rec.storageBox,
    rack: rec.rack,
    pin: rec.bin,
    bin: rec.bin,
    locationStatus: 'ASSIGNED',
    locationAssignedAt: rec.lastInwardDate,
    locationAssignedBy: userByRole.FLA._id,
    locationAssignedByName: userByRole.FLA.name,
    locationHistory: [],
    receivedDate: rec.lastInwardDate,
    lastTransferredBy: userByRole.FLA._id,
    active: true,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
  }));

  // Starter separate balances & transactions for PROTO, VIPRA, WARRANTY
  const transactions = [];
  inventoryRecords.forEach((rec, idx) => {
    transactions.push({
      _id: newObjectId(),
      transactionId: `TXN-INW-VTS0${idx + 1}`,
      type: TRANSACTION_TYPES.INWARD,
      inventoryRecord: rec._id,
      partNumber: rec.partNumber,
      mpn: rec.mpn,
      trackingId: rec.trackingId,
      barcode: rec.barcode,
      program: rec.program,
      rack: rec.rack,
      bin: rec.bin,
      storageBox: rec.storageBox,
      quantity: Math.max(rec.availableQuantity, 20),
      transactionDate: rec.lastInwardDate,
      recipient: 'FLA Central Inventory',
      referenceNumber: `PO-VTS-${100 + idx}`,
      remarks: 'Initial FLA Stock Registration',
      processedBy: userByRole.FLA._id,
      processedByName: userByRole.FLA.name,
      sourceTeam: 'EXTERNAL',
      destinationTeam: 'FLA',
      createdAt: rec.lastInwardDate,
      updatedAt: rec.lastInwardDate,
    });
  });

  // Seed one completed PROTO transfer (ABC123 -> 20 units, Location Pending),
  // one assigned VIPRA transfer (XYZ456 -> 15 units, VIPRA-RACK-1 / VR1-P01),
  // and one assigned WARRANTY transfer (PQR789 -> 10 units, WARRANTY-BAY-1 / WB1-P01).
  const seedTransfers = [
    {
      part: partMap.ABC123,
      teamRole: 'WIP_PROTO',
      teamDisplay: 'WIP PROTO',
      qty: 20,
      prevStock: 0,
      rack: 'Location Pending',
      pin: 'Location Pending',
      locationStatus: 'LOCATION_PENDING',
      reqId: 'REQ-VTS-1001',
      trfId: 'TRF-VTS-9001',
      purpose: 'Proto bench cluster validation',
      when: hoursAgo(5),
    },
    {
      part: partMap.XYZ456,
      teamRole: 'WIP_VIPRA',
      teamDisplay: 'WIP VIPRA',
      qty: 15,
      prevStock: 0,
      rack: 'VIPRA-RACK-1',
      pin: 'VR1-P01',
      locationStatus: 'ASSIGNED',
      reqId: 'REQ-VTS-1002',
      trfId: 'TRF-VTS-9002',
      purpose: 'VIPRA environmental chamber test',
      when: hoursAgo(3),
    },
    {
      part: partMap.PQR789,
      teamRole: 'WIP_WARRANTY',
      teamDisplay: 'WIP WARRANTY',
      qty: 10,
      prevStock: 0,
      rack: 'WARRANTY-BAY-1',
      pin: 'WB1-P01',
      locationStatus: 'ASSIGNED',
      reqId: 'REQ-VTS-1003',
      trfId: 'TRF-VTS-9003',
      purpose: 'Warranty field failure analysis',
      when: hoursAgo(1),
    },
  ];

  const requests = [];

  seedTransfers.forEach((st, idx) => {
    const reqObjId = newObjectId();
    const itemObjId = newObjectId();
    const balObjId = newObjectId();
    const outTxnId = `TXN-OUT-VTS9${idx + 1}`;
    const tinTxnId = `TXN-TIN-VTS9${idx + 1}`;
    const reqUser = userByRole[st.teamRole];

    const assignedStr =
      st.locationStatus === 'ASSIGNED' ? `${st.rack} / ${st.pin}` : 'Location Pending';

    teamInventories.push({
      _id: balObjId,
      inventoryRecord: st.part._id,
      owningTeam: st.teamRole,
      availableQuantity: st.qty,
      receivedQuantity: st.qty,
      lastRequestId: st.reqId,
      lastTransferId: st.trfId,
      assignedLocation: assignedStr,
      rack: st.rack,
      pin: st.pin,
      bin: st.pin,
      locationStatus: st.locationStatus,
      locationAssignedAt: st.locationStatus === 'ASSIGNED' ? st.when : null,
      locationAssignedBy: st.locationStatus === 'ASSIGNED' ? reqUser._id : null,
      locationAssignedByName: st.locationStatus === 'ASSIGNED' ? reqUser.name : '',
      locationHistory:
        st.locationStatus === 'ASSIGNED'
          ? [
              { action: 'RECEIVED_PENDING', fromRack: '', fromPin: '', toRack: 'Location Pending', toPin: 'Location Pending', remarks: `Received ${st.qty} units from FLA (${st.trfId})`, changedBy: userByRole.FLA._id, changedByName: userByRole.FLA.name, changedAt: st.when },
              { action: 'ASSIGNED', fromRack: 'Location Pending', fromPin: 'Location Pending', toRack: st.rack, toPin: st.pin, remarks: 'Initial team storage placement', changedBy: reqUser._id, changedByName: reqUser.name, changedAt: st.when },
            ]
          : [
              { action: 'RECEIVED_PENDING', fromRack: '', fromPin: '', toRack: 'Location Pending', toPin: 'Location Pending', remarks: `Received ${st.qty} units from FLA (${st.trfId}); awaiting team Rack & Pin assignment.`, changedBy: userByRole.FLA._id, changedByName: userByRole.FLA.name, changedAt: st.when },
            ],
      receivedDate: st.when,
      lastTransferredBy: userByRole.FLA._id,
      active: true,
      createdAt: st.when,
      updatedAt: st.when,
    });

    const outTxn = {
      _id: newObjectId(),
      transactionId: outTxnId,
      linkedTransactionId: tinTxnId,
      type: TRANSACTION_TYPES.OUTWARD,
      inventoryRecord: st.part._id,
      partNumber: st.part.partNumber,
      mpn: st.part.mpn,
      trackingId: st.part.trackingId,
      barcode: st.part.barcode,
      program: st.part.program,
      rack: st.part.rack,
      bin: st.part.bin,
      storageBox: st.part.storageBox,
      quantity: st.qty,
      previousTeamStock: st.prevStock,
      totalStockAfterIssue: st.prevStock + st.qty,
      purpose: st.purpose,
      destinationBalance: balObjId,
      destinationRack: st.rack,
      destinationPin: st.pin,
      destinationLocationStatus: st.locationStatus,
      transactionDate: st.when,
      recipient: INVENTORY_TEAM_LABELS[st.teamRole],
      referenceNumber: st.reqId,
      remarks: st.purpose,
      processedBy: userByRole.FLA._id,
      processedByName: userByRole.FLA.name,
      requestId: st.reqId,
      componentRequest: reqObjId,
      requestingTeam: st.teamDisplay,
      transferId: st.trfId,
      sourceTeam: 'FLA',
      destinationTeam: st.teamRole,
      createdAt: st.when,
      updatedAt: st.when,
    };

    const tinTxn = {
      ...outTxn,
      _id: newObjectId(),
      transactionId: tinTxnId,
      linkedTransactionId: outTxnId,
      type: TRANSACTION_TYPES.TRANSFER_IN,
    };

    transactions.push(outTxn, tinTxn);

    requests.push({
      _id: reqObjId,
      requestId: st.reqId,
      isBulk: false,
      requestSource: 'MANUAL',
      uploadedFilename: '',
      itemCount: 1,
      inventoryRecord: st.part._id,
      partNumber: st.part.partNumber,
      mpn: st.part.mpn,
      trackingId: st.part.trackingId,
      barcode: st.part.barcode,
      program: st.part.program,
      rack: st.part.rack,
      bin: st.part.bin,
      storageBox: st.part.storageBox,
      requestingTeam: st.teamDisplay,
      requestedQuantity: st.qty,
      acceptedQuantity: st.qty,
      issuedQuantity: st.qty,
      requiredDate: daysAhead(2),
      purpose: st.purpose,
      status: REQUEST_STATUSES.ISSUED,
      rejectionReason: '',
      flaRemarks: 'Issued from FLA Central Inventory',
      requestedBy: reqUser._id,
      requestedByName: reqUser.name,
      reviewedBy: userByRole.FLA._id,
      reviewedByName: userByRole.FLA.name,
      issuedBy: userByRole.FLA._id,
      issuedByName: userByRole.FLA.name,
      requestedAt: hoursAgo(6),
      reviewedAt: hoursAgo(5.5),
      issuedAt: st.when,
      issueHistory: [
        { transaction: outTxn._id, transactionId: outTxnId, quantity: st.qty, remarks: st.purpose, issuedBy: userByRole.FLA._id, issuedByName: userByRole.FLA.name, issuedAt: st.when },
      ],
      items: [
        {
          _id: itemObjId,
          inventoryRecord: st.part._id,
          partNumber: st.part.partNumber,
          mpn: st.part.mpn,
          trackingId: st.part.trackingId,
          barcode: st.part.barcode,
          program: st.part.program,
          rack: st.part.rack,
          bin: st.part.bin,
          storageBox: st.part.storageBox,
          requestedQuantity: st.qty,
          acceptedQuantity: st.qty,
          issuedQuantity: st.qty,
          flaAvailableAtRequest: st.part.availableQuantity + st.qty,
          minThresholdAtRequest: st.part.minStockThreshold,
          remainingAfterRequest: st.part.availableQuantity,
          thresholdWarning: st.part.availableQuantity <= st.part.minStockThreshold,
          thresholdWarningMessage: '',
          purpose: st.purpose,
          status: REQUEST_STATUSES.ISSUED,
          rejectionReason: '',
          flaRemarks: '',
          reviewedBy: userByRole.FLA._id,
          reviewedByName: userByRole.FLA.name,
          reviewedAt: hoursAgo(5.5),
          issuedBy: userByRole.FLA._id,
          issuedByName: userByRole.FLA.name,
          issuedAt: st.when,
          issueHistory: [
            { transaction: outTxn._id, transactionId: outTxnId, quantity: st.qty, remarks: st.purpose, issuedBy: userByRole.FLA._id, issuedByName: userByRole.FLA.name, issuedAt: st.when },
          ],
        },
      ],
      createdAt: hoursAgo(6),
      updatedAt: st.when,
    });
  });

  // Add 1 PENDING Bulk Request from WIP PROTO (ready for FLA to Review & Issue during demo!)
  requests.unshift({
    _id: newObjectId(),
    requestId: 'REQ-VTS-2001',
    isBulk: true,
    requestSource: 'CART',
    uploadedFilename: '',
    itemCount: 2,
    inventoryRecord: null,
    partNumber: `${partMap.ABC123.partNumber}, ${partMap['VP-TFT-700-TV'].partNumber}`,
    mpn: 'BULK (2 ITEMS)',
    trackingId: 'MULTI-2',
    barcode: '',
    program: 'Skoda, TVS',
    rack: '',
    bin: '',
    storageBox: 'MULTIPLE',
    requestingTeam: 'WIP PROTO',
    requestedQuantity: 12,
    acceptedQuantity: 0,
    issuedQuantity: 0,
    requiredDate: daysAhead(4),
    purpose: 'Pending bulk cluster & TFT build request for FLA review',
    status: REQUEST_STATUSES.PENDING,
    rejectionReason: '',
    flaRemarks: '',
    requestedBy: userByRole.WIP_PROTO._id,
    requestedByName: userByRole.WIP_PROTO.name,
    reviewedBy: null,
    reviewedByName: '',
    issuedBy: null,
    issuedByName: '',
    requestedAt: hoursAgo(0.5),
    reviewedAt: null,
    issuedAt: null,
    issueHistory: [],
    items: [
      {
        _id: newObjectId(),
        inventoryRecord: partMap.ABC123._id,
        partNumber: partMap.ABC123.partNumber,
        mpn: partMap.ABC123.mpn,
        trackingId: partMap.ABC123.trackingId,
        barcode: partMap.ABC123.barcode,
        program: partMap.ABC123.program,
        rack: partMap.ABC123.rack,
        bin: partMap.ABC123.bin,
        storageBox: partMap.ABC123.storageBox,
        requestedQuantity: 5,
        acceptedQuantity: 0,
        issuedQuantity: 0,
        flaAvailableAtRequest: partMap.ABC123.availableQuantity,
        minThresholdAtRequest: partMap.ABC123.minStockThreshold,
        remainingAfterRequest: partMap.ABC123.availableQuantity - 5,
        thresholdWarning: false,
        thresholdWarningMessage: '',
        purpose: 'SoC assembly batch 2',
        status: REQUEST_STATUSES.PENDING,
        rejectionReason: '',
        flaRemarks: '',
        reviewedBy: null,
        reviewedByName: '',
        reviewedAt: null,
        issuedBy: null,
        issuedByName: '',
        issuedAt: null,
        issueHistory: [],
      },
      {
        _id: newObjectId(),
        inventoryRecord: partMap['VP-TFT-700-TV']._id,
        partNumber: partMap['VP-TFT-700-TV'].partNumber,
        mpn: partMap['VP-TFT-700-TV'].mpn,
        trackingId: partMap['VP-TFT-700-TV'].trackingId,
        barcode: partMap['VP-TFT-700-TV'].barcode,
        program: partMap['VP-TFT-700-TV'].program,
        rack: partMap['VP-TFT-700-TV'].rack,
        bin: partMap['VP-TFT-700-TV'].bin,
        storageBox: partMap['VP-TFT-700-TV'].storageBox,
        requestedQuantity: 7,
        acceptedQuantity: 0,
        issuedQuantity: 0,
        flaAvailableAtRequest: partMap['VP-TFT-700-TV'].availableQuantity,
        minThresholdAtRequest: partMap['VP-TFT-700-TV'].minStockThreshold,
        remainingAfterRequest: partMap['VP-TFT-700-TV'].availableQuantity - 7,
        thresholdWarning: false,
        thresholdWarningMessage: '',
        purpose: 'Display bench wiring',
        status: REQUEST_STATUSES.PENDING,
        rejectionReason: '',
        flaRemarks: '',
        reviewedBy: null,
        reviewedByName: '',
        reviewedAt: null,
        issuedBy: null,
        issuedByName: '',
        issuedAt: null,
        issueHistory: [],
      },
    ],
    createdAt: hoursAgo(0.5),
    updatedAt: hoursAgo(0.5),
  });

  state.users = users;
  state.settings = settings;
  state.teamLocations = teamLocations;
  state.inventoryRecords = inventoryRecords;
  state.teamInventories = teamInventories;
  state.requests = requests;
  state.transactions = transactions;
  state.notifications = [];
  state.activeIssueLocks.clear();
  state.lastResetAt = new Date().toISOString();
  if (!state.initializedAt) {
    state.initializedAt = state.lastResetAt;
  }
};

const ensureDemoInitialized = () => {
  if (!state.initializedAt) {
    createInitialDemoData();
  }
  return state;
};

const resetDemoStore = () => {
  createInitialDemoData();
  return state;
};

const getPublicDemoAccountsList = () =>
  DEMO_ACCOUNT_DEFINITIONS.map((c) => ({
    accountKey: c.accountKey,
    role: c.role,
    team: c.team,
    name: c.name,
    email: c.email,
  }));

module.exports = {
  newObjectId,
  DEMO_ACCOUNT_DEFINITIONS,
  getValidatedDemoCredentials,
  ensureDemoInitialized,
  resetDemoStore,
  getPublicDemoAccountsList,
};
