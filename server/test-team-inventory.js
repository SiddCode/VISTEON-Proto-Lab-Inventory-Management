const { connectDB, closeDB, executeQuery, sql } = require('./src/config/db');
const { executeAtomicTeamTransfer } = require('./src/utils/atomicTransfer');
const inventoryRepository = require('./src/repositories/inventoryRepository');
const teamInventoryRepository = require('./src/repositories/teamInventoryRepository');

const BASE_URL = 'http://127.0.0.1:5000/api';

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
  console.log(`   ✅ PASS: ${msg}`);
}

async function apiCall(path, { method = 'GET', token = null, body = null } = {}) {
  const headers = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (body !== null) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, ok: res.ok, data };
}

async function login(email, password) {
  const res = await apiCall('/auth/login', { method: 'POST', body: { email, password } });
  if (!res.ok || !res.data?.token) {
    throw new Error(`Login failed for ${email}: ${JSON.stringify(res.data)}`);
  }
  return res.data;
}

async function runTests() {
  console.log('=============================================================================');
  console.log('VISTEON SEPARATE TEAM-WISE INVENTORY & ATOMIC TRANSFER — 12-POINT TEST SUITE');
  console.log('=============================================================================\n');

  const suffix = Date.now().toString().slice(-6);
  const devSecret = (key) => process.env[`TEST_${key}_PASSWORD`] || process.env.DEV_BOOTSTRAP_SECRET || `${key.toLowerCase()}@2026`;

  const adminAuth = await login('admin@visteon.com', process.env.TEST_ADMIN_PASSWORD || process.env.DEFAULT_ADMIN_PASSWORD || 'admin123');
  const flaAuth = await login('fla@visteon.com', devSecret('FLA'));
  const protoAuth = await login('wip.proto@visteon.com', devSecret('WIP_PROTO'));
  const vipraAuth = await login('wip.vipra@visteon.com', devSecret('WIP_VIPRA'));
  const warrantyAuth = await login('wip.warranty@visteon.com', devSecret('WIP_WARRANTY'));

  // 1. FLA receives new component (500 units)
  console.log('👉 [1-2] Testing FLA Receiving & WIP Inward Block...');
  const createRes = await apiCall('/inventory', {
    method: 'POST',
    token: flaAuth.token,
    body: {
      partNumber: `SEP-PART-${suffix}`,
      mpn: `MPN-SEP-${suffix}`,
      trackingId: `TRK-SEP-${suffix}`,
      program: 'Mahindra',
      quantity: 500,
      minStockThreshold: 20,
      rack: 'Rack A',
      bin: 'BIN-01',
      remarks: 'Separate team inventory baseline test',
    },
  });
  assert(createRes.status === 201 && createRes.data.item.availableQuantity === 500, `FLA received 500 units (${createRes.data.item.partNumber}, barcode=${createRes.data.item.barcode})`);
  const part = createRes.data.item;

  // WIP cannot inward
  for (const [label, wip] of [['WIP PROTO', protoAuth], ['WIP VIPRA', vipraAuth], ['WIP WARRANTY', warrantyAuth]]) {
    const wipInw = await apiCall('/stock/inward', {
      method: 'POST',
      token: wip.token,
      body: { inventoryRecordId: part._id, quantity: 10 },
    });
    assert(wipInw.status === 403, `${label} blocked from Inward (403)`);
  }

  // Snapshot consolidated total before transfers
  const beforeCons = await apiCall(`/team-inventory/consolidated?q=${part.trackingId}`, { token: adminAuth.token });
  const beforeRow = beforeCons.data.items[0];
  assert(
    beforeRow.flaCentral === 500 &&
      beforeRow.wipProto === 0 &&
      beforeRow.wipVipra === 0 &&
      beforeRow.wipWarranty === 0 &&
      beforeRow.totalConsolidated === 500,
    'Initial consolidated breakdown: FLA=500, PROTO=0, VIPRA=0, WARRANTY=0, Total=500'
  );
  console.log('');

  // 3-6 & 9. Transfer to PROTO (100), VIPRA (60), WARRANTY (40)
  console.log('👉 [3-6, 9] Testing Separate Team Transfers (PROTO, VIPRA, WARRANTY) & Barcode Preservation...');
  const submitAcceptIssue = async (wipAuth, qty, label) => {
    const rq = await apiCall('/requests', {
      method: 'POST',
      token: wipAuth.token,
      body: { inventoryRecordId: part._id, requestedQuantity: qty, requiredDate: '2026-12-28', purpose: `${label} transfer test` },
    });
    assert(rq.status === 201, `${label} requested ${qty} units (${rq.data.request.requestId})`);
    const acc = await apiCall(`/requests/${rq.data.request._id}/accept`, { method: 'PATCH', token: flaAuth.token });
    assert(acc.status === 200, `FLA accepted ${rq.data.request.requestId}`);
    const iss = await apiCall(`/requests/${rq.data.request._id}/issue`, {
      method: 'POST',
      token: flaAuth.token,
      body: { issueQuantity: qty, remarks: `Transfer to ${label}` },
    });
    assert(
      iss.status === 200 &&
        iss.data.transferId?.startsWith('TRF-') &&
        iss.data.transaction?.type === 'OUTWARD' &&
        iss.data.destinationTransaction?.type === 'TRANSFER_IN' &&
        iss.data.transaction?.transferId === iss.data.destinationTransaction?.transferId,
      `FLA issued ${qty} to ${label} (${iss.data.transferId}) with linked OUTWARD & TRANSFER_IN transactions`
    );
    return iss.data;
  };

  await submitAcceptIssue(protoAuth, 100, 'WIP PROTO');
  let check1 = (await apiCall(`/team-inventory/consolidated?q=${part.trackingId}`, { token: adminAuth.token })).data.items[0];
  assert(
    check1.flaCentral === 400 && check1.wipProto === 100 && check1.wipVipra === 0 && check1.wipWarranty === 0 && check1.totalConsolidated === 500,
    'After PROTO issue (100): FLA=400, PROTO=100, VIPRA=0, WARRANTY=0, Total=500'
  );

  await submitAcceptIssue(vipraAuth, 60, 'WIP VIPRA');
  let check2 = (await apiCall(`/team-inventory/consolidated?q=${part.trackingId}`, { token: adminAuth.token })).data.items[0];
  assert(
    check2.flaCentral === 340 && check2.wipProto === 100 && check2.wipVipra === 60 && check2.wipWarranty === 0 && check2.totalConsolidated === 500,
    'After VIPRA issue (60): FLA=340, PROTO=100, VIPRA=60, WARRANTY=0, Total=500'
  );

  await submitAcceptIssue(warrantyAuth, 40, 'WIP WARRANTY');
  let check3 = (await apiCall(`/team-inventory/consolidated?q=${part.trackingId}`, { token: adminAuth.token })).data.items[0];
  assert(
    check3.flaCentral === 300 &&
      check3.wipProto === 100 &&
      check3.wipVipra === 60 &&
      check3.wipWarranty === 40 &&
      check3.totalConsolidated === 500 &&
      check3.barcode === part.barcode &&
      check3.trackingId === part.trackingId,
    'After WARRANTY issue (40): FLA=300, PROTO=100, VIPRA=60, WARRANTY=40, Total=500; barcode & trackingId preserved'
  );
  console.log('');

  // 10 & 11. Each WIP team sees ONLY its own inventory; FLA & ADMIN view all; Return-to-FLA works & manual edit blocked
  console.log('👉 [10-11] Testing WIP Team Inventory Isolation, Return-to-FLA, Manual Edit Block & FLA/ADMIN Consolidated Access...');
  const protoInv = await apiCall(`/team-inventory?q=${part.trackingId}&team=WIP_VIPRA`, { token: protoAuth.token });
  assert(
    protoInv.status === 200 &&
      protoInv.data.owningTeam === 'WIP_PROTO' &&
      protoInv.data.items.length === 1 &&
      protoInv.data.items[0].availableQuantity === 100 &&
      protoInv.data.items[0].inventoryRecord.barcode === part.barcode &&
      protoInv.data.teamTotals === undefined,
    'WIP PROTO sees ONLY WIP_PROTO inventory (100 units) even if ?team=WIP_VIPRA passed, and cannot see consolidated teamTotals'
  );

  const vipraInv = await apiCall(`/team-inventory?q=${part.trackingId}`, { token: vipraAuth.token });
  assert(vipraInv.data.items.length === 1 && vipraInv.data.items[0].availableQuantity === 60, 'WIP VIPRA sees ONLY 60 units');

  const warrantyInv = await apiCall(`/team-inventory?q=${part.trackingId}`, { token: warrantyAuth.token });
  assert(warrantyInv.data.items.length === 1 && warrantyInv.data.items[0].availableQuantity === 40, 'WIP WARRANTY sees ONLY 40 units');

  // Block manual tampering on TeamInventory
  const manualTamper = await apiCall(`/team-inventory/${protoInv.data.items[0]._id}`, {
    method: 'PATCH',
    token: protoAuth.token,
    body: { availableQuantity: 9999 },
  });
  assert(manualTamper.status === 403, 'Direct manual quantity modification on TeamInventory is blocked (403)');

  // Test Return-to-FLA: WIP PROTO returns 25 unused units back to FLA
  const returnRes = await apiCall('/team-inventory/return', {
    method: 'POST',
    token: protoAuth.token,
    body: { inventoryRecordId: part._id, returnQuantity: 25, remarks: 'Returning unused proto surplus' },
  });
  assert(
    returnRes.status === 200 &&
      returnRes.data.sourceBalance.availableQuantity === 75 &&
      returnRes.data.destinationBalance.availableQuantity === 325,
    'WIP PROTO returned 25 units to FLA -> PROTO=75, FLA=325'
  );

  // Availability Checker shows FLA Central stock (325) for WIP without exposing other WIP balances
  const avWip = await apiCall(`/availability?q=${part.trackingId}`, { token: vipraAuth.token });
  assert(
    avWip.data.items[0].availableQuantity === 325 &&
      avWip.data.items[0].wipProtoStock === undefined &&
      avWip.data.items[0].myTeamStock === 60,
    'Availability Checker shows FLA Central=325 and hides other WIP team stock from WIP VIPRA'
  );
  const avFla = await apiCall(`/availability?q=${part.trackingId}`, { token: flaAuth.token });
  assert(
    avFla.data.items[0].availableQuantity === 325 &&
      avFla.data.items[0].wipProtoStock === 75 &&
      avFla.data.items[0].wipVipraStock === 60 &&
      avFla.data.items[0].wipWarrantyStock === 40,
    'FLA & ADMIN see all 4 separate team balances in Availability Checker'
  );
  console.log('');

  // 7. Concurrent transfers cannot produce negative stock
  console.log('👉 [7] Testing Concurrent Transfers Safety...');
  const racePartRes = await apiCall('/inventory', {
    method: 'POST',
    token: flaAuth.token,
    body: {
      partNumber: `CONC-TRF-${suffix}`,
      mpn: `MPN-CONC-${suffix}`,
      trackingId: `TRK-CONC-${suffix}`,
      program: 'Honda',
      quantity: 10,
      minStockThreshold: 2,
      rack: 'Rack B',
      bin: 'BIN-07',
    },
  });
  const racePart = racePartRes.data.item;
  const r1 = (await apiCall('/requests', { method: 'POST', token: protoAuth.token, body: { inventoryRecordId: racePart._id, requestedQuantity: 7, requiredDate: '2026-12-30', purpose: 'Concurrent 1' } })).data.request;
  const r2 = (await apiCall('/requests', { method: 'POST', token: vipraAuth.token, body: { inventoryRecordId: racePart._id, requestedQuantity: 7, requiredDate: '2026-12-30', purpose: 'Concurrent 2' } })).data.request;
  await apiCall(`/requests/${r1._id}/accept`, { method: 'PATCH', token: flaAuth.token });
  await apiCall(`/requests/${r2._id}/accept`, { method: 'PATCH', token: flaAuth.token });

  const [ci1, ci2] = await Promise.all([
    apiCall(`/requests/${r1._id}/issue`, { method: 'POST', token: flaAuth.token, body: { issueQuantity: 7 } }),
    apiCall(`/requests/${r2._id}/issue`, { method: 'POST', token: flaAuth.token, body: { issueQuantity: 7 } }),
  ]);
  const concCons = (await apiCall(`/team-inventory/consolidated?q=${racePart.trackingId}`, { token: adminAuth.token })).data.items[0];
  assert(
    [ci1, ci2].filter((x) => x.status === 200).length === 1 &&
      [ci1, ci2].filter((x) => x.status === 400 || x.status === 409).length === 1 &&
      concCons.flaCentral === 3 &&
      concCons.totalConsolidated === 10,
    `Concurrent transfer blocked oversell: FLA=${concCons.flaCentral}, Consolidated Total=${concCons.totalConsolidated} (unchanged)`
  );
  console.log('');

  // 8. Failed transfer rolls back BOTH source deduction and destination addition cleanly
  console.log('👉 [8] Testing Failed Transfer Atomic Rollback (Direct DB Check)...');
  await connectDB();
  const flaBalancesBefore = await teamInventoryRepository.findByInventoryRecordIds([part._id], { owningTeam: 'FLA' });
  const warrantyBalancesBefore = await teamInventoryRepository.findByInventoryRecordIds([part._id], { owningTeam: 'WIP_WARRANTY' });
  const flaBefore = flaBalancesBefore[0];
  const warrantyBefore = warrantyBalancesBefore[0];
  const txnCountResBefore = await executeQuery(
    'SELECT COUNT(1) AS cnt FROM dbo.StockTransactions WHERE inventory_record_id = @id',
    { id: { type: sql.UniqueIdentifier, value: part._id } }
  );
  const txnsBeforeCount = Number(txnCountResBefore.recordset[0]?.cnt || 0);

  let rollbackCaught = false;
  try {
    await executeAtomicTeamTransfer({
      inventoryRecordId: part._id,
      sourceTeam: 'FLA',
      destinationTeam: 'WIP_WARRANTY',
      quantity: 50,
      user: { _id: flaAuth.user.id, name: flaAuth.user.name },
      remarks: 'Simulated mid-transfer failure',
      simulateFailureHook: async (stage) => {
        if (stage === 'AFTER_DEST_ADD') {
          throw new Error('SIMULATED_CRASH_MID_TRANSFER');
        }
      },
    });
  } catch (err) {
    rollbackCaught = err.message === 'SIMULATED_CRASH_MID_TRANSFER';
  }
  assert(rollbackCaught, 'Simulated failure triggered during atomic transfer');

  const flaAfter = (await teamInventoryRepository.findByInventoryRecordIds([part._id], { owningTeam: 'FLA' }))[0];
  const masterAfter = await inventoryRepository.findById(part._id);
  const warrantyAfter = (await teamInventoryRepository.findByInventoryRecordIds([part._id], { owningTeam: 'WIP_WARRANTY' }))[0];
  const txnCountResAfter = await executeQuery(
    'SELECT COUNT(1) AS cnt FROM dbo.StockTransactions WHERE inventory_record_id = @id',
    { id: { type: sql.UniqueIdentifier, value: part._id } }
  );
  const txnsAfterCount = Number(txnCountResAfter.recordset[0]?.cnt || 0);

  assert(
    flaAfter.availableQuantity === flaBefore.availableQuantity &&
      masterAfter.availableQuantity === flaBefore.availableQuantity &&
      (warrantyAfter?.availableQuantity || 0) === (warrantyBefore?.availableQuantity || 0) &&
      txnsAfterCount === txnsBeforeCount,
    `Complete rollback verified: FLA stayed ${flaAfter.availableQuantity}, WARRANTY stayed ${warrantyAfter?.availableQuantity || 0}, transactions unchanged (${txnsAfterCount})`
  );
  await closeDB();
  console.log('');

  // 12. Consolidated Reports & Dashboard verification (no double-counting)
  console.log('👉 [12] Testing Consolidated Reports & Team Dashboards...');
  const trfReport = await apiCall('/reports/transfers', { token: adminAuth.token });
  assert(
    trfReport.status === 200 &&
      trfReport.data.categorySummary &&
      trfReport.data.consolidatedStock?.consolidatedTotalUnits ===
        trfReport.data.consolidatedStock.totals.FLA.totalUnits +
          trfReport.data.consolidatedStock.totals.WIP_PROTO.totalUnits +
          trfReport.data.consolidatedStock.totals.WIP_VIPRA.totalUnits +
          trfReport.data.consolidatedStock.totals.WIP_WARRANTY.totalUnits,
    `Consolidated report calculates total company stock accurately without double-counting: ${trfReport.data.consolidatedStock?.consolidatedTotalUnits} units`
  );

  const adminDash = await apiCall('/dashboard/summary', { token: adminAuth.token });
  assert(
    adminDash.data.kpis.totalCompanyStock === trfReport.data.consolidatedStock?.consolidatedTotalUnits,
    `ADMIN Dashboard Total Company Stock matches Consolidated Report (${adminDash.data.kpis.totalCompanyStock})`
  );

  const protoDash = await apiCall('/dashboard/summary', { token: protoAuth.token });
  assert(protoDash.data.kpis.myInventoryTotal >= 75, `WIP PROTO Dashboard shows My Inventory Total (${protoDash.data.kpis.myInventoryTotal})`);
  console.log('');

  // 13. Double-Click Prevention on Issue Components & Final Acceptance Test (ABC123 -> 200 units)
  console.log('👉 [13] Testing Double-Click Issue Guard & Final Acceptance Scenario (200 -> 50 PROTO, VIPRA, WARRANTY)...');
  const abcRes = await apiCall('/inventory', {
    method: 'POST',
    token: flaAuth.token,
    body: {
      partNumber: `ABC123-${suffix}`,
      mpn: `MPN-ABC123-${suffix}`,
      trackingId: `TRK-ABC123-${suffix}`,
      program: 'Skoda',
      quantity: 200,
      minStockThreshold: 20,
      rack: 'Rack A',
      bin: 'BIN-10',
      remarks: 'Final acceptance test part',
    },
  });
  assert(abcRes.status === 201 && abcRes.data.item.availableQuantity === 200, 'Created ABC123 test component with 200 units in FLA Central Inventory');
  const abcPart = abcRes.data.item;

  // WIP PROTO requests 50
  const reqProtoRes = await apiCall('/requests', {
    method: 'POST',
    token: protoAuth.token,
    body: {
      inventoryRecordId: abcPart._id,
      requestedQuantity: 50,
      requiredDate: '2026-12-31',
      purpose: 'Acceptance test PROTO 50 units',
    },
  });
  assert(reqProtoRes.status === 201 && reqProtoRes.data.request.status === 'PENDING', 'WIP PROTO submitted request (PENDING, no stock movement)');
  const reqProto = reqProtoRes.data.request;

  // Accept request -> verify ZERO stock movement before Issue
  const accProtoRes = await apiCall(`/requests/${reqProto._id}/accept`, { method: 'PATCH', token: flaAuth.token });
  assert(accProtoRes.status === 200 && accProtoRes.data.request.status === 'ACCEPTED', 'FLA accepted request (ACCEPTED)');

  const preIssueMatrix = (await apiCall(`/team-inventory/consolidated?q=${abcPart.trackingId}`, { token: adminAuth.token })).data.items[0];
  assert(
    preIssueMatrix.flaCentral === 200 &&
      preIssueMatrix.wipProto === 0 &&
      preIssueMatrix.wipVipra === 0 &&
      preIssueMatrix.wipWarranty === 0,
    'No stock moved on PENDING/ACCEPTED: FLA=200, PROTO=0, VIPRA=0, WARRANTY=0'
  );

  // Double-click simulation: send TWO simultaneous POST /issue requests for the same accepted request!
  const [dbl1, dbl2] = await Promise.all([
    apiCall(`/requests/${reqProto._id}/issue`, { method: 'POST', token: flaAuth.token, body: { issueQuantity: 50, remarks: 'Double-click test' } }),
    apiCall(`/requests/${reqProto._id}/issue`, { method: 'POST', token: flaAuth.token, body: { issueQuantity: 50, remarks: 'Double-click test' } }),
  ]);
  const successCount = [dbl1, dbl2].filter((r) => r.status === 200).length;
  const rejectedCount = [dbl1, dbl2].filter((r) => r.status === 409 || r.status === 400).length;
  assert(successCount === 1 && rejectedCount === 1, `Double-click blocked duplicate issue (1x 200 OK, 1x ${[dbl1, dbl2].find((r) => r.status !== 200)?.status})`);

  // Verify balances immediately after PROTO issue
  const afterProtoMatrix = (await apiCall(`/team-inventory/consolidated?q=${abcPart.trackingId}`, { token: adminAuth.token })).data.items[0];
  assert(
    afterProtoMatrix.flaCentral === 150 &&
      afterProtoMatrix.wipProto === 50 &&
      afterProtoMatrix.wipVipra === 0 &&
      afterProtoMatrix.wipWarranty === 0,
    'After PROTO issue: FLA=150, WIP_PROTO=50, WIP_VIPRA=0, WIP_WARRANTY=0'
  );

  // Verify WIP PROTO team inventory shows receivedQuantity=50, availableQuantity=50, original barcode & trackingId
  const protoOwnInv = (await apiCall(`/team-inventory?q=${abcPart.trackingId}`, { token: protoAuth.token })).data.items;
  assert(
    protoOwnInv.length === 1 &&
      protoOwnInv[0].receivedQuantity === 50 &&
      protoOwnInv[0].availableQuantity === 50 &&
      protoOwnInv[0].lastRequestId === reqProto.requestId &&
      protoOwnInv[0].inventoryRecord.barcode === abcPart.barcode,
    `WIP PROTO inventory displays ABC123 with receivedQuantity=50, availableQuantity=50, request=${reqProto.requestId}, preserved barcode`
  );

  // Repeat with VIPRA (30 units) and WARRANTY (20 units)
  const reqVipra = (await apiCall('/requests', { method: 'POST', token: vipraAuth.token, body: { inventoryRecordId: abcPart._id, requestedQuantity: 30, requiredDate: '2026-12-31', purpose: 'VIPRA 30' } })).data.request;
  await apiCall(`/requests/${reqVipra._id}/accept`, { method: 'PATCH', token: flaAuth.token });
  const issVipra = await apiCall(`/requests/${reqVipra._id}/issue`, { method: 'POST', token: flaAuth.token, body: { issueQuantity: 30 } });
  assert(issVipra.status === 200, 'FLA issued 30 units to WIP VIPRA');

  const reqWarranty = (await apiCall('/requests', { method: 'POST', token: warrantyAuth.token, body: { inventoryRecordId: abcPart._id, requestedQuantity: 20, requiredDate: '2026-12-31', purpose: 'WARRANTY 20' } })).data.request;
  await apiCall(`/requests/${reqWarranty._id}/accept`, { method: 'PATCH', token: flaAuth.token });
  const issWarranty = await apiCall(`/requests/${reqWarranty._id}/issue`, { method: 'POST', token: flaAuth.token, body: { issueQuantity: 20 } });
  assert(issWarranty.status === 200, 'FLA issued 20 units to WIP WARRANTY');

  const finalMatrix = (await apiCall(`/team-inventory/consolidated?q=${abcPart.trackingId}`, { token: adminAuth.token })).data.items[0];
  assert(
    finalMatrix.flaCentral === 100 &&
      finalMatrix.wipProto === 50 &&
      finalMatrix.wipVipra === 30 &&
      finalMatrix.wipWarranty === 20 &&
      finalMatrix.totalConsolidated === 200,
    'Final Acceptance Matrix: FLA=100, PROTO=50, VIPRA=30, WARRANTY=20, Total=200'
  );

  const vipraOwnInv = (await apiCall(`/team-inventory?q=${abcPart.trackingId}`, { token: vipraAuth.token })).data.items;
  const warrantyOwnInv = (await apiCall(`/team-inventory?q=${abcPart.trackingId}`, { token: warrantyAuth.token })).data.items;
  assert(
    vipraOwnInv.length === 1 && vipraOwnInv[0].receivedQuantity === 30 && vipraOwnInv[0].availableQuantity === 30 &&
    warrantyOwnInv.length === 1 && warrantyOwnInv[0].receivedQuantity === 20 && warrantyOwnInv[0].availableQuantity === 20,
    'VIPRA & WARRANTY team inventories each show only their own received & available balances'
  );

  console.log('\n=============================================================================');
  console.log('🎉 ALL 13 SEPARATE TEAM INVENTORY, DOUBLE-CLICK & ACCEPTANCE TESTS PASSED!');
  console.log('=============================================================================');
}

runTests().catch(async (err) => {
  console.error('\n❌ TEST FAILED:', err);
  try {
    await closeDB();
  } catch {}
  process.exit(1);
});
