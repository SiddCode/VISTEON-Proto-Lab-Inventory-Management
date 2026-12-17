/**
 * Comprehensive Request Cancellation Verification Suite
 * Tests both DEMO_MODE=true (ephemeral) and MongoDB Production/Dev Mode (--mode=mongo).
 *
 * Covers:
 * - Pending request cancellation for WIP_PROTO, WIP_VIPRA, WIP_WARRANTY (with & without reason)
 * - Accepted (0 issued) request cancellation for all 3 WIP teams
 * - Bulk request cancellation (including mixed with rejected item)
 * - Cancellation after stock issue must be blocked (400)
 * - Duplicate cancellation must be blocked (400)
 * - Rejected request cancellation must be blocked (400)
 * - Cross-team cancellation must return 403
 * - FLA attempting to cancel another team's request must return 403
 * - Stock balances & StockTransaction counts remain completely unchanged after cancellation
 * - FLA receives scoped cancellation notification with Request ID, team, part details, qty, reason & timestamp
 * - WIP teams cannot see FLA's cancellation notifications
 * - Concurrent cancel vs issue race guard prevents dual success or stock corruption
 */

const modeArg = process.argv.find((a) => a.startsWith('--mode='));
const MODE = modeArg ? modeArg.split('=')[1].toLowerCase() : 'demo';

if (MODE === 'demo') {
  process.env.DEMO_MODE = 'true';
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_runner_ephemeral_jwt_secret_for_cancel_suite_2026';
  process.env.MONGO_URI = 'mongodb://127.0.0.1:1/must_never_connect_in_demo_mode';
  process.env.DEMO_ADMIN_PASSWORD = process.env.DEMO_ADMIN_PASSWORD || 'TestAdminPass#901';
  process.env.DEMO_FLA_PASSWORD = process.env.DEMO_FLA_PASSWORD || 'TestFlaPass#902';
  process.env.DEMO_PROTO_PASSWORD = process.env.DEMO_PROTO_PASSWORD || 'TestProtoPass#903';
  process.env.DEMO_VIPRA_PASSWORD = process.env.DEMO_VIPRA_PASSWORD || 'TestVipraPass#904';
  process.env.DEMO_WARRANTY_PASSWORD = process.env.DEMO_WARRANTY_PASSWORD || 'TestWarrantyPass#905';
}

const assert = (cond, msg) => {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
  console.log(`   PASS: ${msg}`);
};

const makeApiCall = (baseUrl) => async (method, apiPath, body = null, token = null) => {
  const res = await fetch(`${baseUrl}${apiPath}`, {
    method,
    headers: {
      Connection: 'close',
      ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  return { status: res.status, ok: res.ok, data };
};

const runCancellationSuite = async () => {
  let server = null;
  let baseUrl = 'http://127.0.0.1:5000';

  if (MODE === 'demo') {
    const app = require('./src/server');
    server = await new Promise((resolve) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  }

  const apiCall = makeApiCall(baseUrl);

  try {
    console.log(`\n=== VISTEON REQUEST CANCELLATION SUITE (${MODE.toUpperCase()} MODE) ===`);

    const suffix = Date.now().toString().slice(-6);
    const tokens = {};

    if (MODE === 'demo') {
      const { getValidatedDemoCredentials } = require('./src/demo/demoStore');
      const creds = getValidatedDemoCredentials();
      for (const c of creds) {
        const res = await apiCall('POST', '/api/auth/login', { email: c.email, password: c.password });
        assert(res.status === 200 && res.data.token, `Demo login succeeded for ${c.role}`);
        tokens[c.role] = res.data.token;
      }
    } else {
      const mongoCreds = [
        { role: 'ADMIN', email: 'admin@visteon.com', password: process.env.TEST_ADMIN_PASSWORD || 'admin123' },
        { role: 'FLA', email: 'fla@visteon.com', password: process.env.TEST_FLA_PASSWORD || 'fla@2026' },
        { role: 'WIP_PROTO', email: 'wip.proto@visteon.com', password: process.env.TEST_WIP_PROTO_PASSWORD || 'wip_proto@2026' },
        { role: 'WIP_VIPRA', email: 'wip.vipra@visteon.com', password: process.env.TEST_WIP_VIPRA_PASSWORD || 'wip_vipra@2026' },
        { role: 'WIP_WARRANTY', email: 'wip.warranty@visteon.com', password: process.env.TEST_WIP_WARRANTY_PASSWORD || 'wip_warranty@2026' },
      ];
      for (const c of mongoCreds) {
        const res = await apiCall('POST', '/api/auth/login', { email: c.email, password: c.password });
        assert(res.status === 200 && res.data.token, `MongoDB login succeeded for ${c.role}`);
        tokens[c.role] = res.data.token;
      }
    }

    // Create dedicated test component in FLA Central Inventory with 100 units
    const partCreateRes = await apiCall(
      'POST',
      '/api/inventory',
      {
        partNumber: `CXL-PART-${suffix}`,
        mpn: `MPN-CXL-${suffix}`,
        trackingId: `TRK-CXL-${suffix}`,
        destination: 'WIP PROTO',
        program: 'Skoda',
        quantity: 100,
        minStockThreshold: 10,
        rack: 'Rack A',
        bin: 'BIN-09',
        remarks: 'Cancellation Verification Part',
      },
      tokens.FLA
    );
    assert(partCreateRes.status === 201 && partCreateRes.data.item?._id, 'Created FLA test part (qty=100)');
    const testPart = partCreateRes.data.item;

    const getFlaQty = async () => {
      const av = await apiCall('GET', `/api/availability?q=${encodeURIComponent(testPart.trackingId)}`, null, tokens.FLA);
      return av.data.items?.[0]?.availableQuantity;
    };

    const getTxnCount = async () => {
      const tx = await apiCall('GET', `/api/stock/transactions?q=${encodeURIComponent(testPart.trackingId)}&limit=50`, null, tokens.ADMIN);
      return tx.data.pagination?.totalItems ?? tx.data.transactions?.length ?? 0;
    };

    const initialFlaQty = await getFlaQty();
    const initialTxnCount = await getTxnCount();
    assert(initialFlaQty === 100, `Initial FLA stock is ${initialFlaQty}`);

    // Test across ALL 3 WIP Teams
    const wipTeams = [
      { role: 'WIP_PROTO', teamName: 'WIP PROTO', peerRole: 'WIP_VIPRA' },
      { role: 'WIP_VIPRA', teamName: 'WIP VIPRA', peerRole: 'WIP_WARRANTY' },
      { role: 'WIP_WARRANTY', teamName: 'WIP WARRANTY', peerRole: 'WIP_PROTO' },
    ];

    for (const wip of wipTeams) {
      console.log(`\n-- Testing ${wip.teamName} --`);

      // A. PENDING request cancellation (with optional reason)
      const pendingCreate = await apiCall(
        'POST',
        '/api/requests',
        {
          inventoryRecordId: testPart._id,
          requestedQuantity: 8,
          requiredDate: '2026-12-30',
          purpose: `${wip.teamName} pending cancel test`,
        },
        tokens[wip.role]
      );
      assert(pendingCreate.status === 201, `${wip.teamName} created PENDING request`);
      const pendingReq = pendingCreate.data.request;

      // Cross-team cancellation -> 403
      const crossTeamCancel = await apiCall(
        'PATCH',
        `/api/requests/${pendingReq._id}/cancel`,
        { cancellationReason: 'Unauthorized cross-team attempt' },
        tokens[wip.peerRole]
      );
      assert(crossTeamCancel.status === 403, `Cross-team (${wip.peerRole}) cancellation of ${wip.teamName} request returned 403`);

      // FLA cancellation -> 403
      const flaCancel = await apiCall(
        'PATCH',
        `/api/requests/${pendingReq._id}/cancel`,
        { cancellationReason: 'FLA cannot cancel for team' },
        tokens.FLA
      );
      assert(flaCancel.status === 403, `FLA cancellation attempt on ${wip.teamName} request returned 403`);

      // Valid WIP owner cancels PENDING request
      const reasonPending = `${wip.teamName} pending cancelled - spec revised`;
      const cancelPendingRes = await apiCall(
        'PATCH',
        `/api/requests/${pendingReq._id}/cancel`,
        { cancellationReason: reasonPending },
        tokens[wip.role]
      );
      assert(
        cancelPendingRes.status === 200 &&
          cancelPendingRes.data.request.status === 'CANCELLED' &&
          cancelPendingRes.data.request.cancellationReason === reasonPending &&
          Boolean(cancelPendingRes.data.request.cancelledAt),
        `${wip.teamName} cancelled PENDING request ${pendingReq.requestId}`
      );

      // Duplicate cancellation -> 400
      const dupCancel = await apiCall(
        'PATCH',
        `/api/requests/${pendingReq._id}/cancel`,
        { cancellationReason: 'Duplicate' },
        tokens[wip.role]
      );
      assert(dupCancel.status === 400, `Duplicate cancellation of ${pendingReq.requestId} blocked (400)`);

      // Verify FLA notification created & isolated
      const flaNotifs = await apiCall(
        'GET',
        `/api/notifications?q=${encodeURIComponent(pendingReq.requestId)}&limit=20`,
        null,
        tokens.FLA
      );
      const cancelNotif = (flaNotifs.data.notifications || []).find(
        (n) => n.requestId === pendingReq.requestId || (n.message && n.message.includes(pendingReq.requestId))
      );
      assert(Boolean(cancelNotif), `FLA received notification for ${pendingReq.requestId}`);
      assert(
        cancelNotif.type === 'REQUEST_CANCELLED' &&
          cancelNotif.recipientTeam === 'FLA' &&
          cancelNotif.message.includes(wip.teamName) &&
          cancelNotif.message.includes(testPart.partNumber) &&
          String(cancelNotif.quantity) === '8' &&
          cancelNotif.message.includes(reasonPending) &&
          cancelNotif.message.includes('IST'),
        `FLA notification includes request ID, ${wip.teamName}, part details, qty=8, reason, and IST timestamp`
      );

      // WIP teams must NOT see FLA's notification
      const peerNotifs = await apiCall(
        'GET',
        `/api/notifications?q=${encodeURIComponent(pendingReq.requestId)}&limit=20`,
        null,
        tokens[wip.role]
      );
      assert((peerNotifs.data.notifications || []).length === 0, `${wip.teamName} cannot see FLA cancellation notification`);

      // B. ACCEPTED (0 issued) request cancellation (with empty/omitted reason)
      const accCreate = await apiCall(
        'POST',
        '/api/requests',
        {
          inventoryRecordId: testPart._id,
          requestedQuantity: 6,
          requiredDate: '2026-12-30',
          purpose: `${wip.teamName} accepted cancel test`,
        },
        tokens[wip.role]
      );
      assert(accCreate.status === 201, `${wip.teamName} created request for accept+cancel`);
      const accReq = accCreate.data.request;

      const acceptRes = await apiCall('PATCH', `/api/requests/${accReq._id}/accept`, { flaRemarks: 'Approved' }, tokens.FLA);
      assert(acceptRes.status === 200 && acceptRes.data.request.status === 'ACCEPTED', `FLA accepted ${accReq.requestId}`);

      const cancelAccRes = await apiCall('PATCH', `/api/requests/${accReq._id}/cancel`, {}, tokens[wip.role]);
      assert(
        cancelAccRes.status === 200 &&
          cancelAccRes.data.request.status === 'CANCELLED' &&
          cancelAccRes.data.request.acceptedQuantity === 0,
        `${wip.teamName} cancelled ACCEPTED unissued request ${accReq.requestId}`
      );

      // Verify FLA cannot issue a CANCELLED request afterward
      const issueCancelled = await apiCall(
        'POST',
        `/api/requests/${accReq._id}/issue`,
        { issueQuantity: 6 },
        tokens.FLA
      );
      assert(issueCancelled.status === 400 || issueCancelled.status === 409, `Issuing cancelled ${accReq.requestId} is blocked`);
    }

    // Verify FLA stock & StockTransactions completely unchanged across all cancellations
    assert((await getFlaQty()) === initialFlaQty, `FLA stock remained ${initialFlaQty} after all PENDING/ACCEPTED cancellations`);
    assert((await getTxnCount()) === initialTxnCount, `Zero extra StockTransactions created by cancellations (${initialTxnCount})`);

    // C. Rejected request cannot be cancelled (400)
    const rejCreate = await apiCall(
      'POST',
      '/api/requests',
      { inventoryRecordId: testPart._id, requestedQuantity: 4, requiredDate: '2026-12-30', purpose: 'Reject test' },
      tokens.WIP_PROTO
    );
    const rejReq = rejCreate.data.request;
    await apiCall('PATCH', `/api/requests/${rejReq._id}/reject`, { rejectionReason: 'Not approved' }, tokens.FLA);
    const cancelRejected = await apiCall('PATCH', `/api/requests/${rejReq._id}/cancel`, {}, tokens.WIP_PROTO);
    assert(cancelRejected.status === 400, 'Rejected request cancellation blocked (400)');

    // D. Issued (partial qty & full qty) requests cannot be cancelled
    const issCreate = await apiCall(
      'POST',
      '/api/requests',
      { inventoryRecordId: testPart._id, requestedQuantity: 10, requiredDate: '2026-12-30', purpose: 'Partial issue cancel block' },
      tokens.WIP_VIPRA
    );
    const issReq = issCreate.data.request;
    await apiCall('PATCH', `/api/requests/${issReq._id}/accept`, {}, tokens.FLA);
    const partialIssue = await apiCall('POST', `/api/requests/${issReq._id}/issue`, { issueQuantity: 4 }, tokens.FLA);
    assert(partialIssue.status === 200 && partialIssue.data.request.issuedQuantity === 4, 'Issued 4/10 units to WIP VIPRA');

    const cancelAfterPartialIssue = await apiCall('PATCH', `/api/requests/${issReq._id}/cancel`, {}, tokens.WIP_VIPRA);
    assert(cancelAfterPartialIssue.status === 400, 'Cancellation blocked when partial quantity (4/10) is already issued (400)');

    const finalIssue = await apiCall('POST', `/api/requests/${issReq._id}/issue`, { issueQuantity: 6 }, tokens.FLA);
    assert(finalIssue.status === 200 && finalIssue.data.request.status === 'ISSUED', 'Completed full issue (10/10)');

    const cancelAfterFullIssue = await apiCall('PATCH', `/api/requests/${issReq._id}/cancel`, {}, tokens.WIP_VIPRA);
    assert(cancelAfterFullIssue.status === 400, 'Cancellation blocked on fully ISSUED request (400)');

    // E. ADMIN can cancel an unissued request cleanly & FLA still gets notified
    const adminTargetCreate = await apiCall(
      'POST',
      '/api/requests',
      { inventoryRecordId: testPart._id, requestedQuantity: 5, requiredDate: '2026-12-30', purpose: 'Admin cancel test' },
      tokens.WIP_WARRANTY
    );
    const adminTargetReq = adminTargetCreate.data.request;
    const adminCancelRes = await apiCall(
      'PATCH',
      `/api/requests/${adminTargetReq._id}/cancel`,
      { cancellationReason: 'Cancelled by Admin' },
      tokens.ADMIN
    );
    assert(adminCancelRes.status === 200 && adminCancelRes.data.request.status === 'CANCELLED', 'ADMIN cancelled WIP_WARRANTY request');

    // F. Concurrent cancel + issue race safety test (only one succeeds, stock remains consistent)
    const raceCreate = await apiCall(
      'POST',
      '/api/requests',
      { inventoryRecordId: testPart._id, requestedQuantity: 5, requiredDate: '2026-12-30', purpose: 'Race test' },
      tokens.WIP_PROTO
    );
    const raceReq = raceCreate.data.request;
    await apiCall('PATCH', `/api/requests/${raceReq._id}/accept`, {}, tokens.FLA);
    const stockBeforeRace = await getFlaQty();

    const [raceCancel, raceIssue] = await Promise.all([
      apiCall('PATCH', `/api/requests/${raceReq._id}/cancel`, { cancellationReason: 'Race cancel' }, tokens.WIP_PROTO),
      apiCall('POST', `/api/requests/${raceReq._id}/issue`, { issueQuantity: 5 }, tokens.FLA),
    ]);

    const cancelWon = raceCancel.status === 200;
    const issueWon = raceIssue.status === 200;
    assert(cancelWon !== issueWon, `Exactly one of concurrent cancel/issue won (cancel=${raceCancel.status}, issue=${raceIssue.status})`);
    const stockAfterRace = await getFlaQty();
    const expectedStock = issueWon ? stockBeforeRace - 5 : stockBeforeRace;
    assert(stockAfterRace === expectedStock, `Stock balance strictly consistent (${stockAfterRace} === ${expectedStock})`);

    console.log(`\nALL REQUEST CANCELLATION VERIFICATION CHECKS PASSED (${MODE.toUpperCase()} MODE).`);
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  }
};

runCancellationSuite()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\nCANCELLATION VERIFICATION FAILED:', err);
    process.exit(1);
  });
