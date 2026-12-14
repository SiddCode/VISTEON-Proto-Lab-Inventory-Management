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
  console.log('VISTEON INDEPENDENT TEAM RACK & PIN LOCATION MANAGEMENT — 10-POINT TEST SUITE');
  console.log('==================================================================================\n');

  const suffix = Date.now().toString().slice(-6);
  const adminAuth = await login('admin@visteon.com', 'admin123');
  const flaAuth = await login('fla@visteon.com', 'fla@2026');
  const protoAuth = await login('wip.proto@visteon.com', 'wip_proto@2026');
  const vipraAuth = await login('wip.vipra@visteon.com', 'wip_vipra@2026');
  const warrantyAuth = await login('wip.warranty@visteon.com', 'wip_warranty@2026');

  // TEST 1: FLA & Independent Team Configurations
  console.log('👉 [1] Verifying Independent Storage Configurations Across All 4 Teams...');
  const flaLocs = (await apiCall('/team-locations?team=FLA', { token: flaAuth.token })).data;
  const protoLocs = (await apiCall('/team-locations', { token: protoAuth.token })).data;
  const vipraLocs = (await apiCall('/team-locations', { token: vipraAuth.token })).data;
  const warrantyLocs = (await apiCall('/team-locations', { token: warrantyAuth.token })).data;

  assert(
    flaLocs.racks.some((r) => r.name === 'Rack A') &&
      !protoLocs.racks.some((r) => r.name === 'Rack A') &&
      !vipraLocs.racks.some((r) => r.name === 'Rack A') &&
      !warrantyLocs.racks.some((r) => r.name === 'Rack A'),
    'FLA has Rack A..D while PROTO, VIPRA, and WARRANTY each have distinct non-FLA Rack lists'
  );

  // Add unique Racks & Pins per WIP team + verify duplicate rejection
  const pRackName = `PROTO-Z-${suffix}`;
  const pRackRes = await apiCall('/team-locations/racks', {
    method: 'POST',
    token: protoAuth.token,
    body: { name: pRackName, pins: ['PZ-01', 'PZ-02'] },
  });
  assert(pRackRes.status === 201, `WIP PROTO created custom Rack ${pRackName} with Pins PZ-01, PZ-02`);

  const dupRackRes = await apiCall('/team-locations/racks', {
    method: 'POST',
    token: protoAuth.token,
    body: { name: pRackName.toLowerCase() },
  });
  assert(dupRackRes.status === 409, 'Duplicate Rack name within same team rejected (409)');

  const dupPinRes = await apiCall(`/team-locations/racks/${pRackRes.data.rack._id}/pins`, {
    method: 'POST',
    token: protoAuth.token,
    body: { code: 'pz-01' },
  });
  assert(dupPinRes.status === 409, 'Duplicate Pin code within same Rack rejected (409)');

  const vRackName = `VIPRA-CAB-${suffix}`;
  const vRackRes = await apiCall('/team-locations/racks', {
    method: 'POST',
    token: vipraAuth.token,
    body: { name: vRackName, pins: ['VC-01', 'VC-02'] },
  });
  assert(vRackRes.status === 201, `WIP VIPRA created custom Rack ${vRackName} with Pins VC-01, VC-02`);

  const wRackName = `WARRANTY-BAY-${suffix}`;
  const wRackRes = await apiCall('/team-locations/racks', {
    method: 'POST',
    token: warrantyAuth.token,
    body: { name: wRackName, pins: ['WC-01'] },
  });
  assert(wRackRes.status === 201, `WIP WARRANTY created custom Rack ${wRackName} with Pin WC-01`);
  console.log('');

  // Create Disabled Rack & Pin in PROTO for test #10
  const disRackRes = await apiCall('/team-locations/racks', {
    method: 'POST',
    token: protoAuth.token,
    body: { name: `PROTO-DIS-${suffix}`, pins: ['PD-01'] },
  });
  await apiCall(`/team-locations/racks/${disRackRes.data.rack._id}`, {
    method: 'PATCH',
    token: protoAuth.token,
    body: { active: false },
  });
  const pPinDisabledRes = await apiCall(`/team-locations/racks/${pRackRes.data.rack._id}/pins`, {
    method: 'POST',
    token: protoAuth.token,
    body: { code: 'PZ-OFF' },
  });
  const pzOffPin = pPinDisabledRes.data.rack.pins.find((p) => p.code === 'PZ-OFF');
  await apiCall(`/team-locations/racks/${pRackRes.data.rack._id}/pins/${pzOffPin._id}`, {
    method: 'PATCH',
    token: protoAuth.token,
    body: { active: false },
  });

  // TEST 2 & 3: Create FLA component at Rack A / BIN-10 and issue to PROTO, VIPRA, WARRANTY
  console.log('👉 [2-3, 5-6] Issuing Component from FLA (RACK A / BIN-10) to PROTO, VIPRA & WARRANTY -> Location Pending...');
  const partRes = await apiCall('/inventory', {
    method: 'POST',
    token: flaAuth.token,
    body: {
      partNumber: `LOC-PART-${suffix}`,
      mpn: `MPN-LOC-${suffix}`,
      trackingId: `TRK-LOC-${suffix}`,
      program: 'Skoda',
      quantity: 300,
      minStockThreshold: 20,
      rack: 'Rack A',
      bin: 'BIN-10',
      remarks: 'Location test part',
    },
  });
  const part = partRes.data.item;
  assert(part.rack === 'RACK A' && part.bin === 'BIN-10', 'FLA component stored at RACK A / BIN-10');

  const issueToTeam = async (teamAuth, qty) => {
    const r = (
      await apiCall('/requests', {
        method: 'POST',
        token: teamAuth.token,
        body: { inventoryRecordId: part._id, requestedQuantity: qty, requiredDate: '2026-12-31', purpose: 'Loc test' },
      })
    ).data.request;
    await apiCall(`/requests/${r._id}/accept`, { method: 'PATCH', token: flaAuth.token });
    return (
      await apiCall(`/requests/${r._id}/issue`, {
        method: 'POST',
        token: flaAuth.token,
        body: { issueQuantity: qty },
      })
    ).data;
  };

  const protoIss = await issueToTeam(protoAuth, 50);
  const vipraIss = await issueToTeam(vipraAuth, 40);
  const warrantyIss = await issueToTeam(warrantyAuth, 30);

  assert(
    protoIss.destinationBalance.rack === 'Location Pending' &&
      protoIss.destinationBalance.pin === 'Location Pending' &&
      protoIss.destinationBalance.locationStatus === 'LOCATION_PENDING' &&
      vipraIss.destinationBalance.rack === 'Location Pending' &&
      warrantyIss.destinationBalance.rack === 'Location Pending',
    'PROTO, VIPRA & WARRANTY all received stock with Location Pending (FLA Rack A / BIN-10 NOT copied)'
  );
  console.log('');

  // TEST 8 & 10: RBAC, Cross-team Rack Rejection, and Disabled Location Prevention
  console.log('👉 [8 & 10] Testing Cross-Team Isolation, RBAC, and Disabled/Invalid Location Checks...');
  const crossLocRead = await apiCall('/team-locations?team=WIP_VIPRA', { token: protoAuth.token });
  const crossLocWrite = await apiCall('/team-locations/racks', {
    method: 'POST',
    token: protoAuth.token,
    body: { team: 'FLA', name: 'HACKED-RACK' },
  });
  const flaWriteWip = await apiCall('/team-locations/racks', {
    method: 'POST',
    token: flaAuth.token,
    body: { team: 'WIP_PROTO', name: 'FLA-FORCED-RACK' },
  });
  const flaReadWip = await apiCall('/team-locations?team=WIP_PROTO', { token: flaAuth.token });
  assert(
    crossLocRead.status === 403 &&
      crossLocWrite.status === 403 &&
      flaWriteWip.status === 403 &&
      flaReadWip.status === 200 &&
      flaReadWip.data.canEdit === false,
    'WIP blocked from cross-team locations (403); FLA can VIEW WIP config (read-only) but blocked from modifying (403)'
  );

  // PROTO tries to assign FLA's Rack A or VIPRA's Rack -> must fail (400)!
  const useFlaRack = await apiCall(`/team-inventory/${protoIss.destinationBalance._id}/assign-location`, {
    method: 'PATCH',
    token: protoAuth.token,
    body: { rack: 'Rack A', pin: 'BIN-10' },
  });
  const useVipraRack = await apiCall(`/team-inventory/${protoIss.destinationBalance._id}/assign-location`, {
    method: 'PATCH',
    token: protoAuth.token,
    body: { rack: vRackName, pin: 'VC-01' },
  });
  const flaAssignProto = await apiCall(`/team-inventory/${protoIss.destinationBalance._id}/assign-location`, {
    method: 'PATCH',
    token: flaAuth.token,
    body: { rack: pRackName, pin: 'PZ-01' },
  });
  assert(
    useFlaRack.status === 400 && useVipraRack.status === 400 && flaAssignProto.status === 403,
    'PROTO cannot assign FLA or VIPRA locations (400); FLA cannot overwrite PROTO location (403)'
  );

  // PROTO tries to assign Disabled Rack or Disabled Pin -> must fail (400)!
  const assignDisRack = await apiCall(`/team-inventory/${protoIss.destinationBalance._id}/assign-location`, {
    method: 'PATCH',
    token: protoAuth.token,
    body: { rack: `PROTO-DIS-${suffix}`, pin: 'PD-01' },
  });
  const assignDisPin = await apiCall(`/team-inventory/${protoIss.destinationBalance._id}/assign-location`, {
    method: 'PATCH',
    token: protoAuth.token,
    body: { rack: pRackName, pin: 'PZ-OFF' },
  });
  assert(
    assignDisRack.status === 400 && assignDisPin.status === 400,
    'Disabled Rack and Disabled Pin rejected when assigning location (400)'
  );
  console.log('');

  // TESTS 4, 5, 6, 7, 9: Each WIP team assigns its own Rack & Pin, relocates, preserves history, and keeps others & FLA untouched
  console.log('👉 [4-7, 9] Assigning & Relocating Locations Per Team + Verifying History & Non-Interference...');
  const protoAssign1 = await apiCall(`/team-inventory/${protoIss.destinationBalance._id}/assign-location`, {
    method: 'PATCH',
    token: protoAuth.token,
    body: { rack: pRackName, pin: 'PZ-01', remarks: 'Initial PROTO placement' },
  });
  const vipraAssign = await apiCall(`/team-inventory/${vipraIss.destinationBalance._id}/assign-location`, {
    method: 'PATCH',
    token: vipraAuth.token,
    body: { rack: vRackName, pin: 'VC-01', remarks: 'Initial VIPRA placement' },
  });
  const warrantyAssign = await apiCall(`/team-inventory/${warrantyIss.destinationBalance._id}/assign-location`, {
    method: 'PATCH',
    token: warrantyAuth.token,
    body: { rack: wRackName, pin: 'WC-01', remarks: 'Initial WARRANTY placement' },
  });

  assert(
    protoAssign1.status === 200 &&
      protoAssign1.data.balance.rack === pRackName &&
      protoAssign1.data.balance.pin === 'PZ-01' &&
      protoAssign1.data.balance.locationStatus === 'ASSIGNED' &&
      vipraAssign.status === 200 &&
      vipraAssign.data.balance.rack === vRackName &&
      warrantyAssign.status === 200 &&
      warrantyAssign.data.balance.rack === wRackName,
    'PROTO, VIPRA, and WARRANTY each assigned independent Rack & Pin locations cleanly'
  );

  // Verify occupied Rack/Pin cannot be deleted or disabled while holding components!
  const delOccupiedRack = await apiCall(`/team-locations/racks/${pRackRes.data.rack._id}`, {
    method: 'DELETE',
    token: protoAuth.token,
  });
  const pz01Obj = pRackRes.data.rack.pins.find((p) => p.code === 'PZ-01');
  const disOccupiedPin = await apiCall(`/team-locations/racks/${pRackRes.data.rack._id}/pins/${pz01Obj._id}`, {
    method: 'PATCH',
    token: protoAuth.token,
    body: { active: false },
  });
  assert(
    delOccupiedRack.status === 400 && disOccupiedPin.status === 400,
    'Deleting/disabling occupied Rack or Pin blocked while components are stored there (400)'
  );

  // Relocate PROTO component from PZ-01 -> PZ-02 and verify history + zero cross-team effect
  const protoRelocate = await apiCall(`/team-inventory/${protoIss.destinationBalance._id}/assign-location`, {
    method: 'PATCH',
    token: protoAuth.token,
    body: { rack: pRackName, pin: 'PZ-02', remarks: 'Moved to bench PZ-02' },
  });

  const hist = protoRelocate.data.balance.locationHistory || [];
  assert(
    protoRelocate.status === 200 &&
      protoRelocate.data.balance.pin === 'PZ-02' &&
      hist.length === 3 &&
      hist[0].action === 'RECEIVED_PENDING' &&
      hist[1].action === 'ASSIGNED' &&
      hist[2].action === 'RELOCATED' &&
      hist[2].fromPin === 'PZ-01' &&
      hist[2].toPin === 'PZ-02',
    'Location relocation preserved complete audit trail (RECEIVED_PENDING -> ASSIGNED -> RELOCATED)'
  );

  // Verify FLA master InventoryRecord + VIPRA + WARRANTY remained completely unchanged!
  const flaMasterCheck = (await apiCall(`/inventory/${part._id}`, { token: flaAuth.token })).data.item;
  const vipraBalCheck = (await apiCall(`/team-inventory?q=${part.trackingId}`, { token: vipraAuth.token })).data.items[0];
  const warrantyBalCheck = (await apiCall(`/team-inventory?q=${part.trackingId}`, { token: warrantyAuth.token })).data.items[0];

  assert(
    flaMasterCheck.rack === 'RACK A' &&
      flaMasterCheck.bin === 'BIN-10' &&
      vipraBalCheck.rack === vRackName &&
      vipraBalCheck.pin === 'VC-01' &&
      warrantyBalCheck.rack === wRackName &&
      warrantyBalCheck.pin === 'WC-01',
    'FLA (RACK A / BIN-10), VIPRA (VC-01), and WARRANTY (WC-01) remained 100% untouched after PROTO relocation'
  );

  // Verify location filtering on /api/team-inventory
  const filterPending = (await apiCall(`/team-inventory?locationStatus=LOCATION_PENDING&q=${part.trackingId}`, { token: protoAuth.token })).data.items;
  const filterPin = (await apiCall(`/team-inventory?rack=${encodeURIComponent(pRackName)}&pin=PZ-02`, { token: protoAuth.token })).data.items;
  assert(
    filterPending.length === 0 && filterPin.length === 1 && filterPin[0].pin === 'PZ-02',
    'Location Pending and Rack/Pin filters work accurately on /api/team-inventory'
  );

  console.log('\n==================================================================================');
  console.log('🎉 ALL 10 INDEPENDENT TEAM RACK & PIN LOCATION MANAGEMENT TESTS PASSED!');
  console.log('==================================================================================');
}

runTests().catch((err) => {
  console.error('\n❌ TEST FAILED:', err);
  process.exit(1);
});
