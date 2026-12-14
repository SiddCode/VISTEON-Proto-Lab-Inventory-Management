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
  console.log('==================================================================================');
  console.log('VISTEON BULK REQUESTS & EQUAL 3-TEAM INVENTORY ISOLATION — 13-POINT MANDATORY SUITE');
  console.log('==================================================================================\n');

  const suffix = Date.now().toString().slice(-6);

  const adminAuth = await login('admin@visteon.com', 'admin123');
  const flaAuth = await login('fla@visteon.com', 'fla@2026');
  const protoAuth = await login('wip.proto@visteon.com', 'wip_proto@2026');
  const vipraAuth = await login('wip.vipra@visteon.com', 'wip_vipra@2026');
  const warrantyAuth = await login('wip.warranty@visteon.com', 'wip_warranty@2026');

  // Seed 4 dedicated test components in FLA Central Inventory + 1 zero-stock component
  const createPart = async (label, qty, prog = 'Skoda') => {
    const res = await apiCall('/inventory', {
      method: 'POST',
      token: flaAuth.token,
      body: {
        partNumber: `BLK-${label}-${suffix}`,
        mpn: `MPN-${label}-${suffix}`,
        trackingId: `TRK-${label}-${suffix}`,
        program: prog,
        quantity: qty,
        minStockThreshold: 10,
        rack: 'Rack A',
        bin: 'BIN-01',
        remarks: `Bulk team isolation test component ${label}`,
      },
    });
    assert(res.status === 201, `Created FLA component ${res.data.item.partNumber} (Qty=${qty})`);
    return res.data.item;
  };

  console.log('👉 [Setup] Creating FLA Central Components (A=200, B=150, C=100, D=80, Z=0)...');
  const compA = await createPart('A', 200, 'Skoda');
  const compB = await createPart('B', 150, 'Mahindra');
  const compC = await createPart('C', 100, 'Tata');
  const compD = await createPart('D', 80, 'Honda');
  const compZero = await createPart('ZERO', 0, 'TVS');
  console.log('');

  // TEST 10: Unavailable stock, invalid quantities, duplicates, and team spoofing
  console.log('👉 [10] Testing Bulk Cart Validation (Zero-Stock, Oversell, Negatives, Duplicates, Spoofing)...');
  const badZero = await apiCall('/requests/bulk', {
    method: 'POST',
    token: vipraAuth.token,
    body: {
      items: [{ inventoryRecordId: compZero._id, requestedQuantity: 5 }],
      requiredDate: '2026-12-31',
    },
  });
  assert(badZero.status === 400, 'Bulk request with zero-stock component rejected (400)');

  const badOversell = await apiCall('/requests/bulk', {
    method: 'POST',
    token: vipraAuth.token,
    body: {
      items: [
        { inventoryRecordId: compA._id, requestedQuantity: 10 },
        { inventoryRecordId: compC._id, requestedQuantity: 999 },
      ],
      requiredDate: '2026-12-31',
    },
  });
  assert(badOversell.status === 400 && badOversell.data.itemErrors?.length === 1, 'Bulk request with 1 oversold item fails cleanly with itemErrors');

  const badQty = await apiCall('/requests/bulk', {
    method: 'POST',
    token: warrantyAuth.token,
    body: {
      items: [{ inventoryRecordId: compA._id, requestedQuantity: 0 }],
      requiredDate: '2026-12-31',
    },
  });
  assert(badQty.status === 400, 'Bulk request with zero quantity rejected (400)');

  const badDup = await apiCall('/requests/bulk', {
    method: 'POST',
    token: protoAuth.token,
    body: {
      items: [
        { inventoryRecordId: compA._id, requestedQuantity: 5 },
        { inventoryRecordId: compA._id, requestedQuantity: 10 },
      ],
      requiredDate: '2026-12-31',
    },
  });
  assert(badDup.status === 400, 'Bulk request containing duplicate inventoryRecordId rejected (400)');

  const badSpoof = await apiCall('/requests/bulk', {
    method: 'POST',
    token: vipraAuth.token,
    body: {
      requestingTeam: 'WIP PROTO',
      items: [{ inventoryRecordId: compA._id, requestedQuantity: 5 }],
      requiredDate: '2026-12-31',
    },
  });
  assert(badSpoof.status === 403, 'Bulk request attempting team spoofing rejected (403)');
  console.log('');

  // TESTS 1-3: WIP PROTO bulk request (3 components) -> FLA approve & issue -> ONLY in WIP PROTO
  console.log('👉 [1-3] Testing WIP PROTO Bulk Request (3 Components: A=50, B=40, C=20)...');
  const protoBulkRes = await apiCall('/requests/bulk', {
    method: 'POST',
    token: protoAuth.token,
    body: {
      items: [
        { inventoryRecordId: compA._id, requestedQuantity: 50 },
        { inventoryRecordId: compB._id, requestedQuantity: 40 },
        { inventoryRecordId: compC._id, requestedQuantity: 20 },
      ],
      requiredDate: '2026-12-31',
      purpose: 'PROTO 3-component harness build',
    },
  });
  assert(
    protoBulkRes.status === 201 &&
      protoBulkRes.data.request.isBulk === true &&
      protoBulkRes.data.request.itemCount === 3 &&
      protoBulkRes.data.request.requestingTeam === 'WIP PROTO' &&
      protoBulkRes.data.request.requestedQuantity === 110,
    `PROTO created 1 Parent Request (${protoBulkRes.data.request.requestId}) with 3 items (110 units)`
  );
  const protoReq = protoBulkRes.data.request;

  // FLA approves all 3 items (does NOT deduct stock)
  const protoAcceptRes = await apiCall(`/requests/${protoReq._id}/accept`, {
    method: 'PATCH',
    token: flaAuth.token,
    body: { flaRemarks: 'Approved all 3 PROTO items' },
  });
  assert(
    protoAcceptRes.status === 200 &&
      protoAcceptRes.data.request.status === 'ACCEPTED' &&
      protoAcceptRes.data.request.acceptedQuantity === 110,
    'FLA accepted all 3 items cleanly (ACCEPTED, 0 stock moved)'
  );

  // Confirm FLA stock still untouched before Issue
  const checkPreIssue = (await apiCall(`/availability?q=${compA.trackingId}`, { token: flaAuth.token })).data.items[0];
  assert(checkPreIssue.availableQuantity === 200, 'FLA compA stock remains 200 after bulk accept');

  // FLA issues all 3 items together
  const protoIssueRes = await apiCall(`/requests/${protoReq._id}/issue`, {
    method: 'POST',
    token: flaAuth.token,
    body: { issueAllRemaining: true, remarks: 'Batch issued to WIP PROTO' },
  });
  assert(
    protoIssueRes.status === 200 &&
      protoIssueRes.data.issuedItems.length === 3 &&
      protoIssueRes.data.request.status === 'ISSUED' &&
      protoIssueRes.data.request.issuedQuantity === 110,
    'FLA issued all 3 PROTO items together -> Parent Status ISSUED (110/110)'
  );

  // Check PROTO, VIPRA, WARRANTY consolidated balances
  const matA1 = (await apiCall(`/team-inventory/consolidated?q=${compA.trackingId}`, { token: adminAuth.token })).data.items[0];
  const matB1 = (await apiCall(`/team-inventory/consolidated?q=${compB.trackingId}`, { token: adminAuth.token })).data.items[0];
  const matC1 = (await apiCall(`/team-inventory/consolidated?q=${compC.trackingId}`, { token: adminAuth.token })).data.items[0];
  assert(
    matA1.flaCentral === 150 && matA1.wipProto === 50 && matA1.wipVipra === 0 && matA1.wipWarranty === 0 &&
    matB1.flaCentral === 110 && matB1.wipProto === 40 && matB1.wipVipra === 0 && matB1.wipWarranty === 0 &&
    matC1.flaCentral === 80 && matC1.wipProto === 20 && matC1.wipVipra === 0 && matC1.wipWarranty === 0,
    'PROTO issue deducted FLA (A=150,B=110,C=80) and added ONLY to WIP_PROTO (50,40,20); VIPRA=0, WARRANTY=0'
  );
  console.log('');

  // TESTS 4-5 & 9: WIP VIPRA submits different bulk request -> partial approval, item rejection, selective & partial issue!
  console.log('👉 [4-5 & 9] Testing WIP VIPRA Bulk Request with Granular Approval, Rejection, Partial & Selective Issue...');
  const vipraBulkRes = await apiCall('/requests/bulk', {
    method: 'POST',
    token: vipraAuth.token,
    body: {
      items: [
        { inventoryRecordId: compA._id, requestedQuantity: 30 },
        { inventoryRecordId: compB._id, requestedQuantity: 25 },
        { inventoryRecordId: compD._id, requestedQuantity: 40 },
      ],
      requiredDate: '2026-12-31',
      purpose: 'VIPRA thermal test bench',
    },
  });
  assert(
    vipraBulkRes.status === 201 &&
      vipraBulkRes.data.request.requestingTeam === 'WIP VIPRA' &&
      vipraBulkRes.data.request.itemCount === 3,
    `VIPRA created bulk request ${vipraBulkRes.data.request.requestId} (3 items)`
  );
  const vipraReq = vipraBulkRes.data.request;
  const vItemA = vipraReq.items.find((x) => x.partNumber === compA.partNumber);
  const vItemB = vipraReq.items.find((x) => x.partNumber === compB.partNumber);
  const vItemD = vipraReq.items.find((x) => x.partNumber === compD.partNumber);

  // FLA partially approves compA (30), partially approves compB (15 instead of 25), rejects compD with reason!
  await apiCall(`/requests/${vipraReq._id}/items/${vItemA._id}/decision`, {
    method: 'PATCH',
    token: flaAuth.token,
    body: { action: 'ACCEPT', acceptedQuantity: 30 },
  });
  await apiCall(`/requests/${vipraReq._id}/items/${vItemB._id}/decision`, {
    method: 'PATCH',
    token: flaAuth.token,
    body: { action: 'ACCEPT', acceptedQuantity: 15, flaRemarks: 'Only 15 allocated to VIPRA' },
  });
  const rejNoReason = await apiCall(`/requests/${vipraReq._id}/items/${vItemD._id}/decision`, {
    method: 'PATCH',
    token: flaAuth.token,
    body: { action: 'REJECT', rejectionReason: '' },
  });
  assert(rejNoReason.status === 400, 'Rejecting individual line item without mandatory reason fails (400)');

  const rejItemD = await apiCall(`/requests/${vipraReq._id}/items/${vItemD._id}/decision`, {
    method: 'PATCH',
    token: flaAuth.token,
    body: { action: 'REJECT', rejectionReason: 'Reserved for Warranty OEM campaign' },
  });
  assert(
    rejItemD.status === 200 &&
      rejItemD.data.request.acceptedQuantity === 45 &&
      rejItemD.data.request.status === 'ACCEPTED',
    'Item-level partial approval (A=30, B=15) + item rejection (D=0) succeeded; Parent status = ACCEPTED'
  );

  // Selective partial issue to VIPRA: issue 10 of A and 15 of B first
  const vipraPartIss1 = await apiCall(`/requests/${vipraReq._id}/issue`, {
    method: 'POST',
    token: flaAuth.token,
    body: {
      items: [
        { itemId: vItemA._id, issueQuantity: 10 },
        { itemId: vItemB._id, issueQuantity: 15 },
      ],
      remarks: 'VIPRA wave 1 dispatch',
    },
  });
  assert(
    vipraPartIss1.status === 200 &&
      vipraPartIss1.data.request.status === 'PARTIALLY_ISSUED' &&
      vipraPartIss1.data.request.issuedQuantity === 25,
    'Selective partial issue to WIP VIPRA succeeded -> status PARTIALLY_ISSUED (25/45 issued)'
  );

  // Double-click protection test (check #11) on remaining 20 units of vItemA!
  console.log('\n👉 [11] Testing Concurrent Double-Click Protection on Bulk Item Issue...');
  const [dbl1, dbl2] = await Promise.all([
    apiCall(`/requests/${vipraReq._id}/issue`, {
      method: 'POST',
      token: flaAuth.token,
      body: { items: [{ itemId: vItemA._id, issueQuantity: 20 }] },
    }),
    apiCall(`/requests/${vipraReq._id}/issue`, {
      method: 'POST',
      token: flaAuth.token,
      body: { items: [{ itemId: vItemA._id, issueQuantity: 20 }] },
    }),
  ]);
  const wins = [dbl1, dbl2].filter((r) => r.status === 200).length;
  const blocks = [dbl1, dbl2].filter((r) => r.status === 409 || r.status === 400).length;
  assert(wins === 1 && blocks === 1, `Double-click on VIPRA bulk item prevented duplicate issue (1x 200, 1x 409/400)`);

  // Verify parent request transitioned to ISSUED once all approved items (A=30, B=15) finished and D is REJECTED
  const vipraReqFinal = (await apiCall(`/requests/${vipraReq._id}`, { token: vipraAuth.token })).data.request;
  assert(
    vipraReqFinal.status === 'ISSUED' && vipraReqFinal.issuedQuantity === 45,
    'VIPRA parent request status rolled up cleanly to ISSUED (45/45 approved units issued, 1 rejected)'
  );

  // Verify VIPRA balance entered ONLY WIP_VIPRA Inventory!
  const matA2 = (await apiCall(`/team-inventory/consolidated?q=${compA.trackingId}`, { token: adminAuth.token })).data.items[0];
  const matB2 = (await apiCall(`/team-inventory/consolidated?q=${compB.trackingId}`, { token: adminAuth.token })).data.items[0];
  const matD2 = (await apiCall(`/team-inventory/consolidated?q=${compD.trackingId}`, { token: adminAuth.token })).data.items[0];
  assert(
    matA2.flaCentral === 120 && matA2.wipProto === 50 && matA2.wipVipra === 30 && matA2.wipWarranty === 0 &&
    matB2.flaCentral === 95 && matB2.wipProto === 40 && matB2.wipVipra === 15 && matB2.wipWarranty === 0 &&
    matD2.flaCentral === 80 && matD2.wipVipra === 0,
    'VIPRA issue added ONLY to WIP_VIPRA (A=30, B=15, D=0); PROTO unchanged (50,40), WARRANTY=0, FLA deducted (120,95,80)'
  );
  console.log('');

  // TESTS 6-8: WIP WARRANTY bulk request -> approve & issue -> ONLY in WIP WARRANTY
  console.log('👉 [6-8] Testing WIP WARRANTY Bulk Request (C=35, D=20)...');
  const warrantyBulkRes = await apiCall('/requests/bulk', {
    method: 'POST',
    token: warrantyAuth.token,
    body: {
      items: [
        { inventoryRecordId: compC._id, requestedQuantity: 35 },
        { inventoryRecordId: compD._id, requestedQuantity: 20 },
      ],
      requiredDate: '2026-12-31',
      purpose: 'WARRANTY field replacement batch',
    },
  });
  assert(
    warrantyBulkRes.status === 201 && warrantyBulkRes.data.request.requestingTeam === 'WIP WARRANTY',
    `WARRANTY created bulk request ${warrantyBulkRes.data.request.requestId} (2 items, 55 units)`
  );
  const wReq = warrantyBulkRes.data.request;

  await apiCall(`/requests/${wReq._id}/accept`, { method: 'PATCH', token: flaAuth.token });
  const wIssRes = await apiCall(`/requests/${wReq._id}/issue`, {
    method: 'POST',
    token: flaAuth.token,
    body: { issueAllRemaining: true, remarks: 'Issued to WIP WARRANTY' },
  });
  assert(
    wIssRes.status === 200 &&
      wIssRes.data.request.status === 'ISSUED' &&
      wIssRes.data.issuedItems.length === 2,
    'FLA issued both WARRANTY items -> ISSUED (55/55)'
  );

  // Verify final consolidated matrix across FLA + PROTO + VIPRA + WARRANTY
  const finalC = (await apiCall(`/team-inventory/consolidated?q=${compC.trackingId}`, { token: adminAuth.token })).data.items[0];
  const finalD = (await apiCall(`/team-inventory/consolidated?q=${compD.trackingId}`, { token: adminAuth.token })).data.items[0];
  assert(
    finalC.flaCentral === 45 && finalC.wipProto === 20 && finalC.wipVipra === 0 && finalC.wipWarranty === 35 && finalC.totalConsolidated === 100 &&
    finalD.flaCentral === 60 && finalD.wipProto === 0 && finalD.wipVipra === 0 && finalD.wipWarranty === 20 && finalD.totalConsolidated === 80,
    'WARRANTY issue added ONLY to WIP_WARRANTY (C=35, D=20); Totals match 100% (C=100, D=80)'
  );
  console.log('');

  // TESTS 12-13: Strict Team Request & Inventory Isolation + ADMIN/FLA Full Visibility
  console.log('👉 [12-13] Verifying Strict Per-Team Isolation & ADMIN/FLA All-Inventory Visibility...');
  const protoReqList = (await apiCall('/requests?limit=50', { token: protoAuth.token })).data.requests;
  const vipraReqList = (await apiCall('/requests?limit=50', { token: vipraAuth.token })).data.requests;
  const warrantyReqList = (await apiCall('/requests?limit=50', { token: warrantyAuth.token })).data.requests;

  assert(
    protoReqList.every((r) => r.requestingTeam === 'WIP PROTO') &&
      vipraReqList.every((r) => r.requestingTeam === 'WIP VIPRA') &&
      warrantyReqList.every((r) => r.requestingTeam === 'WIP WARRANTY'),
    'Each WIP team GET /requests returns strictly ONLY its own requests'
  );

  const crossReq1 = await apiCall(`/requests/${vipraReq._id}`, { token: protoAuth.token });
  const crossReq2 = await apiCall(`/requests/${wReq._id}`, { token: vipraAuth.token });
  const crossReq3 = await apiCall(`/requests/${protoReq._id}`, { token: warrantyAuth.token });
  assert(
    crossReq1.status === 403 && crossReq2.status === 403 && crossReq3.status === 403,
    'Direct cross-team GET /requests/:id access is blocked (403) across all 3 WIP teams'
  );

  // Inventory isolation check per team + barcode preserved
  const protoInvC = (await apiCall(`/team-inventory?q=${compC.trackingId}&team=WIP_WARRANTY`, { token: protoAuth.token })).data.items;
  const vipraInvA = (await apiCall(`/team-inventory?q=${compA.trackingId}&team=WIP_PROTO`, { token: vipraAuth.token })).data.items;
  const warrantyInvC = (await apiCall(`/team-inventory?q=${compC.trackingId}&team=FLA`, { token: warrantyAuth.token })).data.items;

  assert(
    protoInvC.length === 1 && protoInvC[0].owningTeam === 'WIP_PROTO' && protoInvC[0].availableQuantity === 20 && protoInvC[0].inventoryRecord.barcode === compC.barcode,
    'PROTO team inventory shows ONLY WIP_PROTO stock (C=20, barcode preserved) even when tampering ?team=WIP_WARRANTY'
  );
  assert(
    vipraInvA.length === 1 && vipraInvA[0].owningTeam === 'WIP_VIPRA' && vipraInvA[0].availableQuantity === 30 && vipraInvA[0].inventoryRecord.barcode === compA.barcode,
    'VIPRA team inventory shows ONLY WIP_VIPRA stock (A=30, barcode preserved) even when tampering ?team=WIP_PROTO'
  );
  assert(
    warrantyInvC.length === 1 && warrantyInvC[0].owningTeam === 'WIP_WARRANTY' && warrantyInvC[0].availableQuantity === 35 && warrantyInvC[0].inventoryRecord.barcode === compC.barcode,
    'WARRANTY team inventory shows ONLY WIP_WARRANTY stock (C=35, barcode preserved) even when tampering ?team=FLA'
  );

  // ADMIN & FLA can inspect all 4 inventories individually
  for (const authObj of [
    { name: 'ADMIN', auth: adminAuth },
    { name: 'FLA', auth: flaAuth },
  ]) {
    for (const tm of ['FLA', 'WIP_PROTO', 'WIP_VIPRA', 'WIP_WARRANTY']) {
      const r = await apiCall(`/team-inventory?team=${tm}&q=${compA.trackingId}`, { token: authObj.auth.token });
      assert(r.status === 200 && r.data.teamTotals !== undefined, `${authObj.name} can inspect ${tm} inventory cleanly`);
    }
  }

  console.log('\n==================================================================================');
  console.log('🎉 ALL 13 BULK REQUEST & 3-TEAM SEPARATE INVENTORY MANDATORY TESTS PASSED!');
  console.log('==================================================================================');
}

runTests().catch((err) => {
  console.error('\n❌ TEST FAILED:', err);
  process.exit(1);
});
