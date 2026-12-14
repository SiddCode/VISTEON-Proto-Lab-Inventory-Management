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

async function loginAccount(email, password) {
  const res = await apiCall('/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  if (!res.ok || !res.data?.token) {
    throw new Error(`Login failed for ${email}: ${JSON.stringify(res.data)}`);
  }
  return res.data;
}

async function runTests() {
  console.log('========================================================================');
  console.log('VISTEON TEAM-BASED ACCESS, AVAILABILITY & REQUEST WORKFLOW — E2E TESTS');
  console.log('========================================================================\n');

  const suffix = Date.now().toString().slice(-6);

  // Resolve dev credentials without hardcoding production secrets
  const devSecret = (key) => process.env[`TEST_${key}_PASSWORD`] || process.env.DEV_BOOTSTRAP_SECRET || `${key.toLowerCase()}@2026`;

  // 0. Login all 5 Fixed Accounts independently
  console.log('👉 [0] Logging in all 5 fixed team accounts...');
  const adminAuth = await loginAccount('admin@visteon.com', process.env.TEST_ADMIN_PASSWORD || process.env.DEFAULT_ADMIN_PASSWORD || 'admin123');
  const flaAuth = await loginAccount('fla@visteon.com', devSecret('FLA'));
  const protoAuth = await loginAccount('wip.proto@visteon.com', devSecret('WIP_PROTO'));
  const vipraAuth = await loginAccount('wip.vipra@visteon.com', devSecret('WIP_VIPRA'));
  const warrantyAuth = await loginAccount('wip.warranty@visteon.com', devSecret('WIP_WARRANTY'));

  assert(adminAuth.user.role === 'ADMIN' && adminAuth.user.team === 'ADMIN', 'ADMIN authenticated with team ADMIN');
  assert(flaAuth.user.role === 'FLA' && flaAuth.user.team === 'FLA', 'FLA authenticated with team FLA');
  assert(protoAuth.user.role === 'WIP_PROTO' && protoAuth.user.team === 'WIP PROTO', 'WIP_PROTO authenticated with team WIP PROTO');
  assert(vipraAuth.user.role === 'WIP_VIPRA' && vipraAuth.user.team === 'WIP VIPRA', 'WIP_VIPRA authenticated with team WIP VIPRA');
  assert(warrantyAuth.user.role === 'WIP_WARRANTY' && warrantyAuth.user.team === 'WIP WARRANTY', 'WIP_WARRANTY authenticated with team WIP WARRANTY');

  // Legacy operator@visteon.com should be inactive & blocked
  const legacyLogin = await apiCall('/auth/login', {
    method: 'POST',
    body: { email: 'operator@visteon.com', password: 'operator123' },
  });
  assert(legacyLogin.status === 403, 'Legacy non-fixed account is preserved inactive and blocked from login');
  console.log('');

  // 1. ADMIN full access & 5-account governance
  console.log('👉 [1] Testing ADMIN access & 5-account User Management rules...');
  const usersRes = await apiCall('/users', { token: adminAuth.token });
  assert(usersRes.status === 200 && usersRes.data.users.length === 5, `ADMIN sees exactly ${usersRes.data.users.length} fixed team accounts`);

  const create6thRes = await apiCall('/users', {
    method: 'POST',
    token: adminAuth.token,
    body: { name: 'Rogue User', email: 'rogue@visteon.com', role: 'ADMIN' },
  });
  assert(create6thRes.status === 403, 'Creating a 6th/arbitrary account via /api/users is blocked (403)');

  const pubRegRes = await apiCall('/auth/register', {
    method: 'POST',
    token: adminAuth.token,
    body: { name: 'Rogue 2', email: 'rogue2@visteon.com', password: 'password123' },
  });
  assert(pubRegRes.status === 403, 'Public/arbitrary registration via /api/auth/register is blocked (403)');

  const settingsRes = await apiCall('/settings', { token: adminAuth.token });
  assert(settingsRes.status === 200, 'ADMIN can access Settings');
  const reportsRes = await apiCall('/reports/outward', { token: adminAuth.token });
  assert(reportsRes.status === 200, 'ADMIN can access Reports');
  const adminDashRes = await apiCall('/dashboard/summary', { token: adminAuth.token });
  assert(adminDashRes.status === 200 && adminDashRes.data.kpis.pendingRequests !== undefined, 'ADMIN dashboard returns inventory + request KPIs');
  console.log('');

  // 2. FLA Inward access & ADMIN-only restrictions
  console.log('👉 [2] Testing FLA inward capability and ADMIN boundary...');
  const flaCreateRes = await apiCall('/inventory', {
    method: 'POST',
    token: flaAuth.token,
    body: {
      partNumber: `FLA-PART-${suffix}`,
      mpn: `MPN-FLA-${suffix}`,
      trackingId: `TRK-FLA-${suffix}`,
      program: 'Mahindra',
      quantity: 20,
      minStockThreshold: 5,
      rack: 'Rack A',
      bin: 'BIN-01',
      remarks: 'Received by FLA for WIP workflow test',
    },
  });
  assert(flaCreateRes.status === 201 && flaCreateRes.data.item?.barcode?.startsWith('VIS-BC-'), `FLA registered part ${flaCreateRes.data.item?.partNumber} with auto-barcode`);
  const testPart = flaCreateRes.data.item;

  // Create a zero-stock item for Out of Stock testing
  const zeroStockRes = await apiCall('/inventory', {
    method: 'POST',
    token: flaAuth.token,
    body: {
      partNumber: `ZERO-PART-${suffix}`,
      mpn: `MPN-ZERO-${suffix}`,
      trackingId: `TRK-ZERO-${suffix}`,
      program: 'Tata',
      quantity: 0,
      minStockThreshold: 5,
      rack: 'Rack B',
      bin: 'BIN-02',
    },
  });
  assert(zeroStockRes.status === 201, 'FLA created zero-stock test item');
  const zeroPart = zeroStockRes.data.item;

  const flaInwardRes = await apiCall('/stock/inward', {
    method: 'POST',
    token: flaAuth.token,
    body: { inventoryRecordId: testPart._id, quantity: 5, remarks: 'FLA stock top-up' },
  });
  assert(flaInwardRes.status === 200 || flaInwardRes.status === 201, `FLA received +5 stock (now ${flaInwardRes.data.item.availableQuantity})`);

  const flaUsersRes = await apiCall('/users', { token: flaAuth.token });
  assert(flaUsersRes.status === 403, 'FLA cannot access ADMIN User Management (403)');
  const flaSettingsRes = await apiCall('/settings', { token: flaAuth.token });
  assert(flaSettingsRes.status === 403, 'FLA cannot access ADMIN Settings (403)');
  const flaDeleteRes = await apiCall(`/inventory/${testPart._id}`, { method: 'DELETE', token: flaAuth.token });
  assert(flaDeleteRes.status === 403, 'FLA cannot delete inventory records (403)');
  console.log('');

  // 3-5. WIP PROTO, WIP VIPRA, WIP WARRANTY blocked from Inward, Outward, Inventory admin, Reports, Users, Settings
  console.log('👉 [3-5] Testing WIP teams blocked from Inward, Outward, Reports, Users, Settings...');
  for (const [label, wip] of [
    ['WIP PROTO', protoAuth],
    ['WIP VIPRA', vipraAuth],
    ['WIP WARRANTY', warrantyAuth],
  ]) {
    const r1 = await apiCall('/inventory', { method: 'GET', token: wip.token });
    const r2 = await apiCall('/inventory', {
      method: 'POST',
      token: wip.token,
      body: { partNumber: 'HACK', mpn: 'HACK', trackingId: 'HACK', program: 'Tata', quantity: 1, rack: 'Rack A', bin: 'BIN-01' },
    });
    const r3 = await apiCall('/stock/inward', { method: 'POST', token: wip.token, body: { inventoryRecordId: testPart._id, quantity: 1 } });
    const r4 = await apiCall('/stock/outward', { method: 'POST', token: wip.token, body: { inventoryRecordId: testPart._id, quantity: 1 } });
    const r5 = await apiCall('/reports/outward', { token: wip.token });
    const r6 = await apiCall('/users', { token: wip.token });
    const r7 = await apiCall('/settings', { token: wip.token });
    const r8 = await apiCall('/auth/profile', { method: 'PUT', token: wip.token, body: { role: 'ADMIN', team: 'ADMIN' } });
    assert(
      [r1.status, r2.status, r3.status, r4.status, r5.status, r6.status, r7.status, r8.status].every((s) => s === 403),
      `${label} blocked (403) from Inventory GET/POST, Stock Inward/Outward, Reports, Users, Settings, and role escalation`
    );
  }
  console.log('');

  // 6. All 5 accounts can use Availability Checker & receive scoped dashboards
  console.log('👉 [6] Testing Availability Checker across all 5 accounts & WIP dashboard isolation...');
  for (const [label, acct] of [
    ['ADMIN', adminAuth],
    ['FLA', flaAuth],
    ['WIP PROTO', protoAuth],
    ['WIP VIPRA', vipraAuth],
    ['WIP WARRANTY', warrantyAuth],
  ]) {
    const av = await apiCall(`/availability?q=${testPart.partNumber}`, { token: acct.token });
    assert(av.status === 200 && av.data.items.length === 1 && av.data.items[0].availableQuantity === 25, `${label} queried Availability Checker (${av.data.items[0]?.availability})`);
  }
  const protoDash = await apiCall('/dashboard/summary', { token: protoAuth.token });
  assert(
    protoDash.status === 200 &&
      protoDash.data.recentInward === undefined &&
      protoDash.data.recentOutward === undefined &&
      protoDash.data.totalQuantity === undefined,
    'WIP dashboard exposes ONLY scoped request KPIs and hides global financial/inward/outward ledgers'
  );
  console.log('');

  // 7. WIP teams submit requests + validation checks
  console.log('👉 [7] Testing WIP Request Submission & Validations...');
  // Spoof another team -> 403
  const spoofTeamRes = await apiCall('/requests', {
    method: 'POST',
    token: protoAuth.token,
    body: {
      inventoryRecordId: testPart._id,
      requestedQuantity: 2,
      requiredDate: '2026-12-20',
      purpose: 'Spoof attempt',
      requestingTeam: 'WIP VIPRA',
    },
  });
  assert(spoofTeamRes.status === 403, 'Team spoofing rejected (403)');

  // Exceed available stock -> 400
  const overReqRes = await apiCall('/requests', {
    method: 'POST',
    token: protoAuth.token,
    body: {
      inventoryRecordId: testPart._id,
      requestedQuantity: 999,
      requiredDate: '2026-12-20',
      purpose: 'Over-stock test',
    },
  });
  assert(overReqRes.status === 400, 'Request exceeding available stock rejected (400)');

  // Request Out of Stock item -> 400
  const zeroReqRes = await apiCall('/requests', {
    method: 'POST',
    token: protoAuth.token,
    body: {
      inventoryRecordId: zeroPart._id,
      requestedQuantity: 1,
      requiredDate: '2026-12-20',
      purpose: 'Zero-stock test',
    },
  });
  assert(zeroReqRes.status === 400, 'Request on Out of Stock item rejected (400)');

  // Valid request by WIP PROTO (10 units)
  const protoReqRes = await apiCall('/requests', {
    method: 'POST',
    token: protoAuth.token,
    body: {
      inventoryRecordId: testPart._id,
      requestedQuantity: 10,
      requiredDate: '2026-12-20',
      purpose: 'Proto cluster harness build',
    },
  });
  assert(protoReqRes.status === 201 && protoReqRes.data.request.status === 'PENDING' && protoReqRes.data.request.requestingTeam === 'WIP PROTO', `WIP PROTO submitted request ${protoReqRes.data.request?.requestId}`);
  const protoReq = protoReqRes.data.request;

  // Valid request by WIP VIPRA (4 units) for rejection test & cancellation test
  const vipraReqRes = await apiCall('/requests', {
    method: 'POST',
    token: vipraAuth.token,
    body: {
      inventoryRecordId: testPart._id,
      requestedQuantity: 4,
      requiredDate: '2026-12-21',
      purpose: 'VIPRA bench check',
    },
  });
  assert(vipraReqRes.status === 201 && vipraReqRes.data.request.requestingTeam === 'WIP VIPRA', `WIP VIPRA submitted request ${vipraReqRes.data.request?.requestId}`);
  const vipraReq = vipraReqRes.data.request;

  // Pending request by WIP WARRANTY for cancel test
  const warrantyReqRes = await apiCall('/requests', {
    method: 'POST',
    token: warrantyAuth.token,
    body: {
      inventoryRecordId: testPart._id,
      requestedQuantity: 3,
      requiredDate: '2026-12-22',
      purpose: 'Warranty teardown',
    },
  });
  const warrantyReq = warrantyReqRes.data.request;
  assert(warrantyReqRes.status === 201, `WIP WARRANTY submitted request ${warrantyReq.requestId}`);
  console.log('');

  // 8-11. Visibility, Team Isolation, Accept/Reject Permissions, and Accept Does NOT Deduct Stock
  console.log('👉 [8-11] Testing FLA visibility, WIP isolation, Accept/Reject RBAC & no-deduct on Accept...');
  const flaList = await apiCall('/requests', { token: flaAuth.token });
  const idsVisibleToFla = flaList.data.requests.map((r) => r.requestId);
  assert(
    idsVisibleToFla.includes(protoReq.requestId) &&
      idsVisibleToFla.includes(vipraReq.requestId) &&
      idsVisibleToFla.includes(warrantyReq.requestId),
    'FLA sees all incoming requests from WIP PROTO, WIP VIPRA, and WIP WARRANTY'
  );

  // WIP isolation
  const protoList = await apiCall('/requests?team=WIP%20VIPRA', { token: protoAuth.token });
  assert(
    protoList.data.requests.every((r) => r.requestingTeam === 'WIP PROTO') &&
      !protoList.data.requests.some((r) => r.requestId === vipraReq.requestId),
    'WIP PROTO list is strictly scoped to WIP PROTO even if ?team=WIP VIPRA param passed'
  );
  const crossGet = await apiCall(`/requests/${vipraReq._id}`, { token: protoAuth.token });
  assert(crossGet.status === 403, 'WIP PROTO cannot fetch WIP VIPRA request by ID (403)');

  // WIP cannot accept/reject/issue
  const wipAccept = await apiCall(`/requests/${protoReq._id}/accept`, { method: 'PATCH', token: protoAuth.token });
  const wipReject = await apiCall(`/requests/${protoReq._id}/reject`, { method: 'PATCH', token: protoAuth.token, body: { rejectionReason: 'Self-reject' } });
  const wipIssue = await apiCall(`/requests/${protoReq._id}/issue`, { method: 'POST', token: protoAuth.token, body: { issueQuantity: 1 } });
  assert(wipAccept.status === 403 && wipReject.status === 403 && wipIssue.status === 403, 'WIP team cannot accept, reject, or issue requests (403)');

  // FLA reject requires mandatory reason
  const missingReasonReject = await apiCall(`/requests/${vipraReq._id}/reject`, {
    method: 'PATCH',
    token: flaAuth.token,
    body: { rejectionReason: '   ' },
  });
  assert(missingReasonReject.status === 400, 'Rejecting without reason rejected (400)');

  const validReject = await apiCall(`/requests/${vipraReq._id}/reject`, {
    method: 'PATCH',
    token: flaAuth.token,
    body: { rejectionReason: 'Allocated to priority proto vehicle build' },
  });
  assert(validReject.status === 200 && validReject.data.request.status === 'REJECTED', `FLA rejected ${vipraReq.requestId} with reason`);

  // FLA accepts protoReq (10 units) -> MUST NOT deduct stock (should stay 25!)
  const acceptRes = await apiCall(`/requests/${protoReq._id}/accept`, {
    method: 'PATCH',
    token: flaAuth.token,
    body: { flaRemarks: 'Approved; collect at FLA window' },
  });
  assert(acceptRes.status === 200 && acceptRes.data.request.status === 'ACCEPTED' && acceptRes.data.request.acceptedQuantity === 10, `FLA accepted ${protoReq.requestId}`);

  const avAfterAccept = await apiCall(`/availability?q=${testPart.trackingId}`, { token: flaAuth.token });
  assert(avAfterAccept.data.items[0].availableQuantity === 25, 'Stock remained 25 after Acceptance (NO stock deducted)');
  console.log('');

  // 12-14. Partial & Full Issue, Linked OUTWARD StockTransaction, and Over-Issue / Cancel Guard
  console.log('👉 [12-14] Testing Partial Issue, Full Issue, Linked OUTWARD Transaction & Cancel rules...');
  // Partial issue: 4 out of 10
  const partIssueRes = await apiCall(`/requests/${protoReq._id}/issue`, {
    method: 'POST',
    token: flaAuth.token,
    body: { issueQuantity: 4, remarks: 'Partial handover batch 1' },
  });
  assert(
    partIssueRes.status === 200 &&
      partIssueRes.data.request.status === 'PARTIALLY_ISSUED' &&
      partIssueRes.data.request.issuedQuantity === 4 &&
      partIssueRes.data.item.availableQuantity === 21 &&
      partIssueRes.data.transaction.type === 'OUTWARD' &&
      partIssueRes.data.transaction.requestId === protoReq.requestId,
    `Partial issue (4/10) succeeded -> stock=21, status=PARTIALLY_ISSUED, linked TXN=${partIssueRes.data.transaction.transactionId}`
  );

  // Over-issue exceeding remaining (7 > 6 remaining) rejected
  const overIssueRes = await apiCall(`/requests/${protoReq._id}/issue`, {
    method: 'POST',
    token: flaAuth.token,
    body: { issueQuantity: 7 },
  });
  assert(overIssueRes.status === 400, 'Issuing more than remaining accepted quantity (7 > 6) rejected (400)');

  // Remaining issue: 6 out of 6
  const finalIssueRes = await apiCall(`/requests/${protoReq._id}/issue`, {
    method: 'POST',
    token: flaAuth.token,
    body: { issueQuantity: 6, remarks: 'Final handover batch 2' },
  });
  assert(
    finalIssueRes.status === 200 &&
      finalIssueRes.data.request.status === 'ISSUED' &&
      finalIssueRes.data.request.issuedQuantity === 10 &&
      finalIssueRes.data.item.availableQuantity === 15 &&
      finalIssueRes.data.transaction.requestId === protoReq.requestId,
    `Final issue (6/6) succeeded -> stock=15, status=ISSUED, linked TXN=${finalIssueRes.data.transaction.transactionId}`
  );

  // Cannot cancel already issued request
  const cancelIssued = await apiCall(`/requests/${protoReq._id}/cancel`, { method: 'PATCH', token: protoAuth.token });
  assert(cancelIssued.status === 400, 'Cannot cancel an already ISSUED request (400)');

  // Can cancel own PENDING request (WIP WARRANTY)
  const cancelPending = await apiCall(`/requests/${warrantyReq._id}/cancel`, { method: 'PATCH', token: warrantyAuth.token });
  assert(cancelPending.status === 200 && cancelPending.data.request.status === 'CANCELLED', `WIP WARRANTY cancelled pending request ${warrantyReq.requestId}`);
  console.log('');

  // 17. Concurrent Issue Race Condition Guard
  console.log('👉 [17] Testing Concurrent Issues Cannot Cause Negative Stock...');
  const racePartRes = await apiCall('/inventory', {
    method: 'POST',
    token: flaAuth.token,
    body: {
      partNumber: `RACE-PART-${suffix}`,
      mpn: `MPN-RACE-${suffix}`,
      trackingId: `TRK-RACE-${suffix}`,
      program: 'Honda',
      quantity: 5,
      minStockThreshold: 2,
      rack: 'Rack C',
      bin: 'BIN-05',
    },
  });
  const racePart = racePartRes.data.item;

  // Two WIP teams request 4 units each (both valid while stock = 5)
  const raceReq1 = (
    await apiCall('/requests', {
      method: 'POST',
      token: protoAuth.token,
      body: { inventoryRecordId: racePart._id, requestedQuantity: 4, requiredDate: '2026-12-25', purpose: 'Race 1' },
    })
  ).data.request;
  const raceReq2 = (
    await apiCall('/requests', {
      method: 'POST',
      token: vipraAuth.token,
      body: { inventoryRecordId: racePart._id, requestedQuantity: 4, requiredDate: '2026-12-25', purpose: 'Race 2' },
    })
  ).data.request;

  await apiCall(`/requests/${raceReq1._id}/accept`, { method: 'PATCH', token: flaAuth.token });
  await apiCall(`/requests/${raceReq2._id}/accept`, { method: 'PATCH', token: flaAuth.token });

  // Issue both simultaneously -> only ONE can succeed (5 - 4 = 1), other must fail safely!
  const [rIssue1, rIssue2] = await Promise.all([
    apiCall(`/requests/${raceReq1._id}/issue`, { method: 'POST', token: flaAuth.token, body: { issueQuantity: 4 } }),
    apiCall(`/requests/${raceReq2._id}/issue`, { method: 'POST', token: flaAuth.token, body: { issueQuantity: 4 } }),
  ]);

  const successes = [rIssue1, rIssue2].filter((r) => r.status === 200).length;
  const failures = [rIssue1, rIssue2].filter((r) => r.status === 400 || r.status === 409).length;
  const raceCheck = await apiCall(`/availability?q=${racePart.trackingId}`, { token: flaAuth.token });
  assert(
    successes === 1 && failures === 1 && raceCheck.data.items[0].availableQuantity === 1,
    `Concurrent issue guard prevented negative stock (1 succeeded, 1 blocked, remaining=${raceCheck.data.items[0].availableQuantity})`
  );

  // Verify FLA transactions include linked requestId (2 OUTWARD + 2 TRANSFER_IN)
  const flaTxns = await apiCall(`/stock/transactions?type=OUTWARD&q=${protoReq.requestId}`, { token: flaAuth.token });
  const teamTxns = await apiCall(`/stock/transactions?type=TRANSFER_IN&q=${protoReq.requestId}`, { token: flaAuth.token });
  assert(
    flaTxns.status === 200 &&
      flaTxns.data.transactions.length === 2 &&
      teamTxns.status === 200 &&
      teamTxns.data.transactions.length === 2,
    `StockTransaction audit ledger has 2 OUTWARD and 2 linked TRANSFER_IN records for ${protoReq.requestId}`
  );

  console.log('\n========================================================================');
  console.log('🎉 ALL 5-ACCOUNT TEAM WORKFLOW & SECURITY ACCEPTANCE TESTS PASSED!');
  console.log('========================================================================');
}

runTests().catch((err) => {
  console.error('\n❌ TEST FAILED:', err);
  process.exit(1);
});
