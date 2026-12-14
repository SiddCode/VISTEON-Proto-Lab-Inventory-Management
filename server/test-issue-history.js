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
  console.log('VISTEON SEPARATE ISSUED COMPONENTS & ISSUE HISTORY MODULE — 9-POINT TEST SUITE');
  console.log('==================================================================================\n');

  const suffix = Date.now().toString().slice(-6);
  const adminAuth = await login('admin@visteon.com', 'admin123');
  const flaAuth = await login('fla@visteon.com', 'fla@2026');
  const protoAuth = await login('wip.proto@visteon.com', 'wip_proto@2026');
  const vipraAuth = await login('wip.vipra@visteon.com', 'wip_vipra@2026');
  const warrantyAuth = await login('wip.warranty@visteon.com', 'wip_warranty@2026');

  // Setup FLA Central Component with 100 units
  console.log('👉 [Setup] Creating FLA component ISS-TEST with 100 units...');
  const partRes = await apiCall('/inventory', {
    method: 'POST',
    token: flaAuth.token,
    body: {
      partNumber: `ISS-TEST-${suffix}`,
      mpn: `MPN-ISS-${suffix}`,
      trackingId: `TRK-ISS-${suffix}`,
      program: 'Skoda',
      quantity: 100,
      minStockThreshold: 10,
      rack: 'Rack A',
      bin: 'BIN-01',
    },
  });
  const part = partRes.data.item;
  assert(partRes.status === 201 && part.availableQuantity === 100, `Created ${part.partNumber} (Qty=100)`);

  const requestAndIssue = async (teamAuth, reqQty, issueQty, purpose) => {
    const reqRes = await apiCall('/requests', {
      method: 'POST',
      token: teamAuth.token,
      body: { inventoryRecordId: part._id, requestedQuantity: reqQty, requiredDate: '2026-12-31', purpose },
    });
    const r = reqRes.data.request;
    await apiCall(`/requests/${r._id}/accept`, { method: 'PATCH', token: flaAuth.token });
    const issRes = await apiCall(`/requests/${r._id}/issue`, {
      method: 'POST',
      token: flaAuth.token,
      body: { issueQuantity: issueQty, remarks: purpose },
    });
    return issRes.data;
  };

  // TESTS 1-3 & 5: PROTO receives 10 units, then 2 units separately -> check separate records + stock separation!
  console.log('\n👉 [1-3, 5] Issuing 10 units then 2 units separately to WIP PROTO...');
  const protoIss1 = await requestAndIssue(protoAuth, 10, 10, 'PROTO initial stock');
  const protoIss2 = await requestAndIssue(protoAuth, 2, 2, 'PROTO second urgent batch');

  const protoHistRes = await apiCall(`/issue-history?partNumber=${part.partNumber}`, { token: protoAuth.token });
  assert(
    protoHistRes.status === 200 && protoHistRes.data.issues.length === 2,
    'WIP PROTO Issue History preserves 2 separate issue records (never merged into 1)'
  );

  // Latest first ordering!
  const latestProto = protoHistRes.data.issues[0];
  const earlierProto = protoHistRes.data.issues[1];
  assert(
    latestProto.issueId === protoIss2.transferId &&
      latestProto.previouslyExistingStock === 10 &&
      latestProto.quantityIssued === 2 &&
      latestProto.totalStockAfterIssue === 12 &&
      earlierProto.issueId === protoIss1.transferId &&
      earlierProto.previouslyExistingStock === 0 &&
      earlierProto.quantityIssued === 10 &&
      earlierProto.totalStockAfterIssue === 10,
    `Exact stock separation verified: Issue #2 shows prev=10 + new=2 -> total=12; Issue #1 shows prev=0 + new=10 -> total=10`
  );

  // Check partial issue records ACTUAL issued quantity (not requested quantity)
  const partialReq = (
    await apiCall('/requests', {
      method: 'POST',
      token: protoAuth.token,
      body: { inventoryRecordId: part._id, requestedQuantity: 5, requiredDate: '2026-12-31', purpose: 'Partial test' },
    })
  ).data.request;
  await apiCall(`/requests/${partialReq._id}/accept`, { method: 'PATCH', token: flaAuth.token });
  const partialIss = (
    await apiCall(`/requests/${partialReq._id}/issue`, {
      method: 'POST',
      token: flaAuth.token,
      body: { issueQuantity: 3, remarks: 'Partial issue 3 of 5' },
    })
  ).data;
  const protoHistAfterPartial = (await apiCall(`/issue-history?partNumber=${part.partNumber}`, { token: protoAuth.token })).data.issues;
  assert(
    protoHistAfterPartial.length === 3 &&
      protoHistAfterPartial[0].issueId === partialIss.transferId &&
      protoHistAfterPartial[0].quantityIssued === 3 &&
      protoHistAfterPartial[0].previouslyExistingStock === 12 &&
      protoHistAfterPartial[0].totalStockAfterIssue === 15,
    'Partial issue (3 of 5) recorded actual quantityIssued=3 cleanly (prev=12, total=15)'
  );

  // TEST 4: Repeat for WIP VIPRA and WIP WARRANTY independently
  console.log('\n👉 [4] Testing Independent Issue History & Stock Separation for VIPRA and WARRANTY...');
  await requestAndIssue(vipraAuth, 5, 5, 'VIPRA initial');
  await requestAndIssue(vipraAuth, 2, 2, 'VIPRA batch 2');
  await requestAndIssue(warrantyAuth, 8, 8, 'WARRANTY initial');
  await requestAndIssue(warrantyAuth, 2, 2, 'WARRANTY batch 2');

  const vipraHist = (await apiCall(`/issue-history?partNumber=${part.partNumber}`, { token: vipraAuth.token })).data.issues;
  const warrHist = (await apiCall(`/issue-history?partNumber=${part.partNumber}`, { token: warrantyAuth.token })).data.issues;

  assert(
    vipraHist.length === 2 &&
      vipraHist[0].previouslyExistingStock === 5 &&
      vipraHist[0].quantityIssued === 2 &&
      vipraHist[0].totalStockAfterIssue === 7 &&
      warrHist.length === 2 &&
      warrHist[0].previouslyExistingStock === 8 &&
      warrHist[0].quantityIssued === 2 &&
      warrHist[0].totalStockAfterIssue === 10,
    'VIPRA (prev=5, new=2, total=7) & WARRANTY (prev=8, new=2, total=10) tracked independently'
  );

  // TEST 6: Verify authoritative backend UTC timestamp, IST Date/Time with HH:MM:SS, and Issuer identity
  console.log('\n👉 [6] Verifying Backend UTC Storage, IST Date/Time Format & Issuer Identity...');
  assert(
    Boolean(latestProto.issuedAtUtc) &&
      latestProto.issuedAtUtc.endsWith('Z') &&
      Boolean(latestProto.issueDateIst) &&
      /\d{2}:\d{2}:\d{2}.*IST/.test(latestProto.issueTimeIst) &&
      latestProto.issuedByName === flaAuth.user.name &&
      latestProto.from === 'FLA Central Inventory',
    `Authoritative timestamp stored UTC (${latestProto.issuedAtUtc}), displayed IST (${latestProto.issueDateIst} ${latestProto.issueTimeIst}), Issued By: ${latestProto.issuedByName}`
  );

  // TEST 7 & 8: RBAC Isolation vs FLA & ADMIN Consolidated History + View Details read-only check
  console.log('\n👉 [7-8] Verifying Per-Team Issue History Isolation & FLA/ADMIN Consolidated Access...');
  const crossTeamSpoof = await apiCall(`/issue-history?team=WIP_VIPRA`, { token: protoAuth.token });
  const crossRecordRead = await apiCall(`/issue-history/${vipraHist[0]._id}`, { token: protoAuth.token });
  assert(
    crossTeamSpoof.status === 403 && crossRecordRead.status === 403,
    'WIP PROTO blocked from viewing WIP VIPRA issue history list or single issue record (403)'
  );

  const flaAll = (await apiCall(`/issue-history?partNumber=${part.partNumber}`, { token: flaAuth.token })).data;
  const adminAll = (await apiCall(`/issue-history?partNumber=${part.partNumber}`, { token: adminAuth.token })).data;
  const flaVipraFiltered = (await apiCall(`/issue-history?partNumber=${part.partNumber}&team=WIP_VIPRA`, { token: flaAuth.token })).data;
  assert(
    flaAll.issues.length === 7 &&
      adminAll.issues.length === 7 &&
      flaAll.summary.totalQuantityIssued === 32 &&
      flaVipraFiltered.issues.length === 2,
    'FLA & ADMIN see all 7 cross-team issue records (totalQty=32) and can filter by team cleanly'
  );

  // Opening View Details multiple times never modifies stock!
  await apiCall(`/issue-history/${latestProto._id}`, { token: protoAuth.token });
  await apiCall(`/issue-history/${latestProto._id}`, { token: protoAuth.token });
  const protoBalCheck = (await apiCall(`/team-inventory?q=${part.trackingId}`, { token: protoAuth.token })).data.items[0];
  assert(protoBalCheck.availableQuantity === 15, 'Viewing issue record details never alters stock (remained 15)');

  // TEST 9: Assigning Rack/Pin updates location info on issue records WITHOUT changing original issue date/time/qty/issuer!
  console.log('\n👉 [9] Testing Rack/Pin Assignment Updates Issue Location Without Altering Timestamp or Qty...');
  const origUtc = latestProto.issuedAtUtc;
  const origDateIst = latestProto.issueDateIst;
  const origTimeIst = latestProto.issueTimeIst;
  const origQty = latestProto.quantityIssued;
  const origIssuer = latestProto.issuedByName;

  const assignRes = await apiCall(`/team-inventory/${protoBalCheck._id}/assign-location`, {
    method: 'PATCH',
    token: protoAuth.token,
    body: { rack: 'PROTO-RACK-1', pin: 'PR1-P01', remarks: 'Bin assignment after receipt' },
  });
  assert(assignRes.status === 200, 'WIP PROTO assigned PROTO-RACK-1 / PR1-P01 cleanly');

  const updatedIssue = (await apiCall(`/issue-history/${latestProto._id}`, { token: protoAuth.token })).data.issue;
  assert(
    updatedIssue.rack === 'PROTO-RACK-1' &&
      updatedIssue.pin === 'PR1-P01' &&
      updatedIssue.issuedAtUtc === origUtc &&
      updatedIssue.issueDateIst === origDateIst &&
      updatedIssue.issueTimeIst === origTimeIst &&
      updatedIssue.quantityIssued === origQty &&
      updatedIssue.issuedByName === origIssuer,
    'Issue location updated to PROTO-RACK-1 / PR1-P01 while original UTC/IST timestamp, qty, and issuer remained 100% immutable'
  );

  console.log('\n==================================================================================');
  console.log('🎉 ALL 9 SEPARATE ISSUED COMPONENTS & ISSUE HISTORY TESTS PASSED!');
  console.log('==================================================================================');
}

runTests().catch((err) => {
  console.error('\n❌ TEST FAILED:', err);
  process.exit(1);
});
