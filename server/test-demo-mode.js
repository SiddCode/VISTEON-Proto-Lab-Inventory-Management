/**
 * Comprehensive Automated Verification Suite for VISTEON DEMO Mode (Ephemeral In-Memory Mode)
 *
 * Sets DEMO_MODE=true BEFORE loading `src/server.js` (bypassing SQL Server cleanly),
 * exercising all 5 fixed roles (ADMIN, FLA, WIP_PROTO, WIP_VIPRA, WIP_WARRANTY) and all 12 safeguards.
 */
process.env.DEMO_MODE = 'true';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_runner_ephemeral_jwt_secret_for_demo_suite_verification_2026';
process.env.MSSQL_SERVER = '127.0.0.1';
process.env.MSSQL_PORT = '1';
process.env.MSSQL_DATABASE = 'must_never_connect_in_demo_mode';

// Inject test-only demo passwords cleanly via environment variables (zero fallback defaults in app code)
process.env.DEMO_ADMIN_PASSWORD = process.env.DEMO_ADMIN_PASSWORD || 'TestAdminPass#901';
process.env.DEMO_FLA_PASSWORD = process.env.DEMO_FLA_PASSWORD || 'TestFlaPass#902';
process.env.DEMO_PROTO_PASSWORD = process.env.DEMO_PROTO_PASSWORD || 'TestProtoPass#903';
process.env.DEMO_VIPRA_PASSWORD = process.env.DEMO_VIPRA_PASSWORD || 'TestVipraPass#904';
process.env.DEMO_WARRANTY_PASSWORD = process.env.DEMO_WARRANTY_PASSWORD || 'TestWarrantyPass#905';

const { spawnSync } = require('child_process');
const path = require('path');
const { isDbConnected } = require('./src/config/db');
const { getValidatedDemoCredentials } = require('./src/demo/demoStore');
const app = require('./src/server');

let BASE_URL = '';

const assert = (cond, msg) => {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
};

const apiCall = async (method, apiPath, body = null, token = null, headers = {}) => {
  const res = await fetch(`${BASE_URL}${apiPath}`, {
    method,
    headers: {
      Connection: 'close',
      ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body ? (body instanceof FormData ? body : JSON.stringify(body)) : undefined,
  });

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();
  return { status: res.status, headers: res.headers, data };
};

const runSuite = async () => {
  console.log('=== Starting VISTEON DEMO Mode Automated Verification ===');

  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const port = server.address().port;
  BASE_URL = `http://127.0.0.1:${port}`;

  try {
    // 1. Health & Runtime Mode Check
    assert(isDbConnected() === false, 'SQL Server connection must remain disconnected in DEMO_MODE=true');
    const healthRes = await apiCall('GET', '/api/health');
    const health = healthRes.data;
    assert(healthRes.status === 200, `Health HTTP status expected 200, got ${healthRes.status}`);
    assert(health.status === 'healthy', 'Health must be healthy');
    assert(health.mode === 'DEMO', 'Mode must be DEMO');
    assert(health.ephemeral === true, 'Ephemeral must be true');
    assert(health.database?.readyState === 0, 'Database readyState must remain 0');
    console.log('[PASS] 1. Express app loaded in DEMO_MODE=true with zero database connection.');

    // Root health check returns JSON with mode DEMO
    const rootProbe = await apiCall('GET', '/', null, null, { Accept: 'application/json' });
    assert(rootProbe.status === 200 && rootProbe.data.mode === 'DEMO', 'Root / probe must report mode DEMO');

    // 2. Demo Accounts Security Check (Must NEVER expose passwords or hashes) & 5-Role Authentication
    const accRes = await apiCall('GET', '/api/demo/accounts');
    assert(accRes.status === 200 && Array.isArray(accRes.data.accounts) && accRes.data.accounts.length === 5, 'Must expose 5 dedicated demo accounts');

    const rawAccountsJson = JSON.stringify(accRes.data);
    assert(!rawAccountsJson.includes('$2a$') && !rawAccountsJson.includes('$2b$'), 'Public /api/demo/accounts must NEVER contain bcrypt hashes');
    const allowedKeys = new Set(['accountKey', 'role', 'team', 'name', 'email']);
    for (const acc of accRes.data.accounts) {
      assert(!('password' in acc) && !('passwordHash' in acc) && !('hash' in acc), 'Public /api/demo/accounts must NEVER contain password fields');
      const extraKeys = Object.keys(acc).filter((k) => !allowedKeys.has(k));
      assert(extraKeys.length === 0, `Unexpected fields in public account: ${extraKeys.join(',')}`);
      assert(!/demo/i.test(acc.name || '') && !/demo/i.test(acc.email || ''), `User-facing account metadata must not contain Demo terminology, got ${acc.name} <${acc.email}>`);
      assert(acc.email.endsWith('@visteon.com'), `Expected corporate portal email, got ${acc.email}`);
    }

    const credMap = Object.fromEntries(getValidatedDemoCredentials().map((c) => [c.role, c]));
    const tokens = {};
    for (const acc of accRes.data.accounts) {
      const cred = credMap[acc.role];
      assert(!rawAccountsJson.includes(cred.password), `Public /api/demo/accounts leaked password for ${acc.role}`);
      const loginRes = await apiCall('POST', '/api/auth/login', {
        email: acc.email,
        password: cred.password,
      });
      assert(loginRes.status === 200 && loginRes.data.token, `Login must succeed for ${acc.role}`);
      assert(loginRes.headers.get('x-visteon-mode') === 'DEMO', 'X-Visteon-Mode header must be DEMO');
      tokens[acc.role] = loginRes.data.token;
    }
    console.log('[PASS] 2. Public /api/demo/accounts omits passwords/hashes, and all 5 demo roles authenticate.');

    // 3. Safeguard Check: Reset MUST require ADMIN (401 public, 403 non-ADMIN)
    const unauthReset = await apiCall('POST', '/api/demo/reset');
    assert(unauthReset.status === 401, `Unauthenticated reset must fail with 401, got ${unauthReset.status}`);

    for (const nonAdmin of ['FLA', 'WIP_PROTO', 'WIP_VIPRA', 'WIP_WARRANTY']) {
      const denied = await apiCall('POST', '/api/demo/reset', null, tokens[nonAdmin]);
      assert(denied.status === 403, `Reset by ${nonAdmin} must return 403, got ${denied.status}`);
    }
    console.log('[PASS] 3. Safeguard verified: POST /api/demo/reset strictly ADMIN-only (401/403 enforced).');

    // 4. Role Authorization Check: WIP teams cannot inward stock, create parts, or add users
    const protoCreateAttempt = await apiCall(
      'POST',
      '/api/inventory',
      { partNumber: 'BAD-1', mpn: 'M1', trackingId: 'T1', program: 'Skoda', quantity: 10, rack: 'Rack A', bin: 'B1' },
      tokens.WIP_PROTO
    );
    assert(protoCreateAttempt.status === 403, 'WIP team must be blocked (403) from creating parts');

    const vipraUsersAttempt = await apiCall('GET', '/api/users', null, tokens.WIP_VIPRA);
    assert(vipraUsersAttempt.status === 403, 'Non-ADMIN must be blocked from /api/users');
    console.log('[PASS] 4. Backend RBAC verified across inward and user management endpoints.');

    // 5. FLA Inward Part Creation (Auto Barcode + Rack A/B/C/D dropdown enforcement)
    const badRackRes = await apiCall(
      'POST',
      '/api/inventory',
      { partNumber: 'DEMO-BAD-RACK', mpn: 'M99', trackingId: 'T-BAD', destination: 'WIP PROTO', program: 'Skoda', quantity: 20, rack: 'Rack Z', bin: 'B1' },
      tokens.FLA
    );
    assert(badRackRes.status === 400, 'Invalid rack outside Rack A..D must return 400');

    const missingDestRes = await apiCall(
      'POST',
      '/api/inventory',
      { partNumber: 'DEMO-NO-DEST', mpn: 'M98', trackingId: 'T-NODEST', program: 'Skoda', quantity: 10, rack: 'Rack A', bin: 'B1' },
      tokens.FLA
    );
    assert(missingDestRes.status === 400, 'Missing destination must return 400');

    const goodPartRes = await apiCall(
      'POST',
      '/api/inventory',
      {
        partNumber: 'DEMO-E2E-PART',
        mpn: 'MPN-E2E-001',
        trackingId: 'TRK-E2E-001',
        destination: 'WIP PROTO',
        program: 'Skoda',
        quantity: 200,
        minStockThreshold: 25,
        rack: 'Rack B',
        bin: 'BIN-07',
        remarks: 'Demo automated part',
      },
      tokens.FLA
    );
    assert(goodPartRes.status === 201, `FLA create part failed: ${JSON.stringify(goodPartRes.data)}`);
    assert(goodPartRes.data.item.barcode && goodPartRes.data.item.barcode.startsWith('VIS-BC-'), 'Auto barcode required');
    const createdPartId = goodPartRes.data.item._id;
    console.log('[PASS] 5. FLA registered component with automatic Code-128 barcode and validated Rack B.');

    // 6. All 3 WIP Teams Independently Request, FLA Accepts (no premature stock change), Then Issues
    const teamScenarios = [
      { role: 'WIP_PROTO', qty: 40, rack: 'Proto E Rack', pin: 'BIN-02' },
      { role: 'WIP_VIPRA', qty: 30, rack: 'VIPRA-RACK-1', pin: 'VR1-P02' },
      { role: 'WIP_WARRANTY', qty: 20, rack: 'WARRANTY-BAY-1', pin: 'WB1-P02' },
    ];

    const balanceIdsByRole = {};

    for (const sc of teamScenarios) {
      // Check Availability Checker from team perspective
      const availRes = await apiCall('GET', `/api/availability?q=DEMO-E2E-PART`, null, tokens[sc.role]);
      assert(availRes.status === 200 && availRes.data.items.length === 1, 'Availability Checker must return DEMO-E2E-PART');

      // Submit bulk request
      const reqRes = await apiCall(
        'POST',
        '/api/requests/bulk',
        {
          items: [{ inventoryRecordId: createdPartId, requestedQuantity: sc.qty }],
          purpose: `Automated demo request for ${sc.role}`,
        },
        tokens[sc.role]
      );
      assert(reqRes.status === 201, `Request failed for ${sc.role}: ${JSON.stringify(reqRes.data)}`);
      const requestMongoId = reqRes.data.request._id;

      // FLA Accepts -> Central stock MUST remain untouched until Issue
      const flaBeforeIssue = await apiCall('GET', `/api/inventory/${createdPartId}`, null, tokens.FLA);
      const qtyBeforeIssue = flaBeforeIssue.data.item.availableQuantity;

      const accRes = await apiCall('PATCH', `/api/requests/${requestMongoId}/accept`, {}, tokens.FLA);
      assert(accRes.status === 200 && accRes.data.request.status === 'ACCEPTED', 'Request status must become ACCEPTED');

      const flaAfterAccept = await apiCall('GET', `/api/inventory/${createdPartId}`, null, tokens.FLA);
      assert(
        flaAfterAccept.data.item.availableQuantity === qtyBeforeIssue,
        'Accepting request MUST NOT deduct FLA stock'
      );

      // FLA Issues Components -> Deducts FLA, adds ONLY to requesting team, creates IST issue history
      const issRes = await apiCall('POST', `/api/requests/${requestMongoId}/issue`, { remarks: `Physical issue to ${sc.role}` }, tokens.FLA);
      assert(issRes.status === 200 && issRes.data.request.status === 'ISSUED', `Issue failed for ${sc.role}`);

      // Double-click protection: issuing again must return 400 already issued
      const reIssueRes = await apiCall('POST', `/api/requests/${requestMongoId}/issue`, {}, tokens.FLA);
      assert(reIssueRes.status === 400, 'Re-issuing completed request must fail cleanly');

      // Verify destination team inventory & initial Location Pending
      const teamInvRes = await apiCall('GET', `/api/team-inventory?q=DEMO-E2E-PART`, null, tokens[sc.role]);
      assert(teamInvRes.status === 200 && teamInvRes.data.items.length === 1, `${sc.role} must see issued part`);
      const bal = teamInvRes.data.items[0];
      assert(bal.availableQuantity === sc.qty, `${sc.role} expected qty ${sc.qty}, got ${bal.availableQuantity}`);
      assert(bal.rack === 'Location Pending' && bal.pin === 'Location Pending', 'New receipt must start Location Pending');
      assert(bal.inventoryRecord.barcode === goodPartRes.data.item.barcode, 'Barcode must be preserved across transfer');
      balanceIdsByRole[sc.role] = bal._id;

      // Verify another WIP team cannot hijack or read this team's request or assign its location
      const otherRole = sc.role === 'WIP_PROTO' ? 'WIP_VIPRA' : 'WIP_PROTO';
      const hijackLoc = await apiCall(
        'PATCH',
        `/api/team-inventory/${bal._id}/assign-location`,
        { rack: sc.rack, pin: sc.pin },
        tokens[otherRole]
      );
      assert(hijackLoc.status === 403, 'Cross-team location assignment must fail with 403');
    }

    // Verify exact conservation of total units across FLA + PROTO + VIPRA + WARRANTY: 200 - (40+30+20) = 110 in FLA
    const consRes = await apiCall('GET', '/api/team-inventory/consolidated?q=DEMO-E2E-PART', null, tokens.ADMIN);
    assert(consRes.status === 200 && consRes.data.items.length === 1, 'Consolidated view failed');
    const row = consRes.data.items[0];
    assert(
      row.flaCentral === 110 && row.wipProto === 40 && row.wipVipra === 30 && row.wipWarranty === 20 && row.totalConsolidated === 200,
      `Conservation mismatch: ${JSON.stringify(row)}`
    );
    console.log('[PASS] 6. All 3 WIP teams issued independently with exact balance conservation (110 + 40 + 30 + 20 = 200).');

    // 7. Team-Specific Independent Rack/Pin Assignment & Issue History Timestamp Immutability
    for (const sc of teamScenarios) {
      // Read history BEFORE assigning location
      const histBefore = await apiCall('GET', `/api/issue-history?partNumber=DEMO-E2E-PART`, null, tokens[sc.role]);
      assert(histBefore.status === 200 && histBefore.data.issues.length === 1, `${sc.role} issue history missing`);
      const issueEntryBefore = histBefore.data.issues[0];
      assert(issueEntryBefore.issueTimeIst && issueEntryBefore.issueTimeIst.includes('IST'), 'Issue time must display IST');

      // Assign team-specific Rack/Pin
      const assignRes = await apiCall(
        'PATCH',
        `/api/team-inventory/${balanceIdsByRole[sc.role]}/assign-location`,
        { rack: sc.rack, pin: sc.pin },
        tokens[sc.role]
      );
      assert(assignRes.status === 200, `Assign location failed for ${sc.role}: ${JSON.stringify(assignRes.data)}`);

      // Reject cross-team Rack (e.g. assigning FLA Rack A to WIP_PROTO)
      const invalidTeamRack = await apiCall(
        'PATCH',
        `/api/team-inventory/${balanceIdsByRole[sc.role]}/assign-location`,
        { rack: 'Rack A', pin: 'BIN-01' },
        tokens[sc.role]
      );
      assert(invalidTeamRack.status === 400, 'WIP team must not be allowed to use FLA Rack A');

      // Re-verify Issue History shows updated location while timestamp stays immutable
      const histAfter = await apiCall('GET', `/api/issue-history?partNumber=DEMO-E2E-PART`, null, tokens[sc.role]);
      const issueEntryAfter = histAfter.data.issues[0];
      assert(issueEntryAfter.rack === sc.rack && issueEntryAfter.pin === sc.pin, 'Issue history must show assigned Rack/Pin');
      assert(issueEntryAfter.issuedAtUtc === issueEntryBefore.issuedAtUtc, 'Original issue timestamp must remain immutable');
    }

    // Verify FLA Master Record location stayed Rack B / BIN-07 untouched
    const flaFinal = await apiCall('GET', `/api/inventory/${createdPartId}`, null, tokens.FLA);
    assert(flaFinal.data.item.rack === 'RACK B' && flaFinal.data.item.bin === 'BIN-07', 'FLA Rack/Bin must remain untouched');
    console.log('[PASS] 7. Independent team Rack/Pin locations and immutable IST issue history verified.');

    // 8. ADMIN-Authenticated Demo Reset
    const adminReset = await apiCall('POST', '/api/demo/reset', null, tokens.ADMIN);
    assert(adminReset.status === 200 && adminReset.data.mode === 'DEMO', 'ADMIN reset must succeed');
    const afterResetCheck = await apiCall('GET', '/api/availability?q=DEMO-E2E-PART', null, tokens.ADMIN);
    assert(afterResetCheck.data.items.length === 0, 'Demo-created E2E part must be cleared after ADMIN reset');
    console.log('[PASS] 8. ADMIN-authenticated reset restored starter Demo store cleanly.');

    // 9. Fail-Fast Startup Verification when JWT_SECRET is missing or < 32 chars
    for (const modeFlag of ['true', 'false']) {
      for (const badSecret of ['', 'short_secret_under_32_chars']) {
        const failFastRes = spawnSync(process.execPath, [path.join(__dirname, 'src', 'server.js')], {
          cwd: __dirname,
          env: {
            ...process.env,
            DEMO_MODE: modeFlag,
            NODE_ENV: 'production',
            JWT_SECRET: badSecret,
            DEMO_JWT_SECRET: '',
          },
          encoding: 'utf8',
        });
        assert(
          failFastRes.status !== 0,
          `Server must fail fast (non-zero exit) for invalid JWT_SECRET ('${badSecret ? 'too-short' : 'empty'}') in DEMO_MODE=${modeFlag}`
        );
        const stderr = String(failFastRes.stderr || '');
        assert(
          stderr.includes('FATAL:'),
          `Expected FATAL startup error on stderr for DEMO_MODE=${modeFlag}`
        );
        if (badSecret) {
          assert(!stderr.includes(badSecret), 'Startup error log must NEVER print secret value');
        }
      }
    }
    console.log('[PASS] 9. Startup fail-fast verified for missing and too-short (<32 chars) JWT secrets in both DEMO and Production modes.');

    // 10. Fail-Fast Startup Verification when ANY required DEMO_*_PASSWORD is missing
    const requiredPasswordVars = [
      'DEMO_ADMIN_PASSWORD',
      'DEMO_FLA_PASSWORD',
      'DEMO_PROTO_PASSWORD',
      'DEMO_VIPRA_PASSWORD',
      'DEMO_WARRANTY_PASSWORD',
    ];
    for (const missingVar of requiredPasswordVars) {
      const failPassRes = spawnSync(process.execPath, [path.join(__dirname, 'src', 'server.js')], {
        cwd: __dirname,
        env: {
          ...process.env,
          DEMO_MODE: 'true',
          NODE_ENV: 'production',
          [missingVar]: '',
        },
        encoding: 'utf8',
      });
      assert(
        failPassRes.status !== 0,
        `DEMO server must fail fast (non-zero exit) when ${missingVar} is missing`
      );
      const stderr = String(failPassRes.stderr || '');
      assert(
        stderr.includes(missingVar),
        `Expected error naming missing variable '${missingVar}' on stderr, got: ${stderr}`
      );
    }
    console.log('[PASS] 10. DEMO startup fail-fast verified for all 5 required DEMO_*_PASSWORD environment variables.');

    // Verify Not Assigned appears with 0 units in Stock by Program even before any Not Assigned part exists
    const dashStarterCheck = await apiCall('GET', '/api/dashboard/summary', null, tokens.FLA);
    assert(
      dashStarterCheck.status === 200 &&
        dashStarterCheck.data.stockByProgram.some((p) => p._id === 'Not Assigned' && p.totalQuantity === 0),
      'Stock by Program must include Not Assigned with 0 units cleanly'
    );

    // 11. Destination Routing, Default 'Not Assigned' & Custom Program Reuse, Mixed Bulk Import & Isolated Notifications
    const ExcelJS = require('exceljs');

    // 11a. Default Program 'Not Assigned' + Unique Auto Barcode + Destination WIP_VIPRA
    const defaultProgPart = await apiCall(
      'POST',
      '/api/inventory',
      {
        partNumber: 'PART-DEST-VIPRA',
        mpn: 'MPN-DEST-V01',
        trackingId: 'TRK-DEST-V01',
        destination: 'WIP VIPRA',
        quantity: 45,
        minStockThreshold: 10,
        rack: 'Rack A',
        bin: 'BIN-03',
        remarks: 'VIPRA Telemetry Module',
      },
      tokens.FLA
    );
    assert(defaultProgPart.status === 201, `VIPRA assigned part failed: ${JSON.stringify(defaultProgPart.data)}`);
    assert(defaultProgPart.data.item.program === 'Not Assigned', `Expected default program 'Not Assigned', got '${defaultProgPart.data.item.program}'`);
    assert(defaultProgPart.data.item.destinationTeam === 'WIP_VIPRA', 'Expected destinationTeam WIP_VIPRA');
    assert(defaultProgPart.data.item.barcode && defaultProgPart.data.item.barcode.startsWith('VIS-BC-'), 'Auto Code 128 barcode required');

    // 11b. Custom Program Creation, Persistence, and Duplicate Prevention
    const customProgPart = await apiCall(
      'POST',
      '/api/inventory',
      {
        partNumber: 'PART-CUST-WAR',
        mpn: 'MPN-DEST-W01',
        trackingId: 'TRK-DEST-W01',
        destination: 'WIP WARRANTY',
        program: 'Custom',
        customProgram: 'Rivian EV',
        quantity: 30,
        minStockThreshold: 5,
        rack: 'Rack C',
        bin: 'BIN-09',
        remarks: 'Warranty Diagnostic Unit',
      },
      tokens.FLA
    );
    assert(customProgPart.status === 201, `Custom program create failed: ${JSON.stringify(customProgPart.data)}`);
    assert(customProgPart.data.item.program === 'Rivian EV', 'Expected custom program Rivian EV saved');

    // Verify new custom program is returned cleanly in /api/inventory/programs
    const progsRes = await apiCall('GET', '/api/inventory/programs', null, tokens.FLA);
    assert(progsRes.status === 200 && progsRes.data.programs.includes('Rivian EV'), 'Rivian EV must persist for reuse in programs list');

    // Verify duplicate custom program rejection (case-insensitive)
    const dupProgRes = await apiCall(
      'POST',
      '/api/inventory',
      {
        partNumber: 'PART-DUP-PROG',
        mpn: 'MPN-DP-01',
        trackingId: 'TRK-DP-01',
        destination: 'WIP PROTO',
        program: 'Custom',
        customProgram: 'rivian ev',
        quantity: 10,
        rack: 'Rack A',
        bin: 'BIN-01',
      },
      tokens.FLA
    );
    assert(dupProgRes.status === 409, `Duplicate custom program must return 409, got ${dupProgRes.status}`);

    // Reuse saved custom program on subsequent create
    const reuseProgRes = await apiCall(
      'POST',
      '/api/inventory',
      {
        partNumber: 'PART-REUSE-PR',
        mpn: 'MPN-REUSE-01',
        trackingId: 'TRK-REUSE-01',
        destination: 'WIP PROTO',
        program: 'Rivian EV',
        quantity: 12,
        rack: 'Rack D',
        bin: 'BIN-02',
      },
      tokens.FLA
    );
    assert(reuseProgRes.status === 201 && reuseProgRes.data.item.program === 'Rivian EV', 'Saved custom program must be reusable');
    assert(reuseProgRes.data.item.barcode !== customProgPart.data.item.barcode, 'Each part must receive unique barcode');

    // 11c. Incoming Assigned Items vs Physical Stock & Notification Isolation
    // Verify WIP_VIPRA sees incoming assigned item (NOT added to physical team inventory total)
    const vipraInvRes = await apiCall('GET', '/api/team-inventory', null, tokens.WIP_VIPRA);
    const vipraIncoming = await apiCall('GET', '/api/team-inventory/incoming', null, tokens.WIP_VIPRA);
    assert(vipraIncoming.status === 200 && vipraIncoming.data.items.some((i) => i.partNumber === 'PART-DEST-VIPRA'), 'WIP VIPRA must see incoming assigned item');
    assert(!vipraInvRes.data.items.some((b) => b.inventoryRecord?.partNumber === 'PART-DEST-VIPRA'), 'Incoming assigned item MUST NOT appear in physical TeamInventory before FLA issue confirmation');

    // Verify notification delivery & strict WIP isolation
    const vipraNotifs = await apiCall('GET', '/api/notifications', null, tokens.WIP_VIPRA);
    const protoNotifs = await apiCall('GET', '/api/notifications', null, tokens.WIP_PROTO);
    const warrantyNotifs = await apiCall('GET', '/api/notifications', null, tokens.WIP_WARRANTY);
    assert(
      vipraNotifs.status === 200 &&
      vipraNotifs.data.notifications.some((n) => n.message === 'FLA added a new item for WIP VIPRA.' && n.partNumber === 'PART-DEST-VIPRA' && n.read === false),
      'WIP VIPRA must receive unread notification from FLA'
    );
    assert(
      !protoNotifs.data.notifications.some((n) => n.recipientTeam !== 'WIP_PROTO'),
      'WIP PROTO must NEVER see notifications belonging to VIPRA or WARRANTY'
    );
    assert(
      warrantyNotifs.data.notifications.some((n) => n.message === 'FLA added a new item for WIP WARRANTY.' && n.partNumber === 'PART-CUST-WAR'),
      'WIP WARRANTY must receive its own notification'
    );

    // Cross-team mark-read blocked (403)
    const targetVipraNotif = vipraNotifs.data.notifications[0];
    const crossReadAttempt = await apiCall('PATCH', `/api/notifications/${targetVipraNotif._id}/read`, null, tokens.WIP_PROTO);
    assert(crossReadAttempt.status === 403, `Cross-team mark-read must return 403, got ${crossReadAttempt.status}`);

    // Own-team mark-read succeeds & decrements unread count
    const ownReadRes = await apiCall('PATCH', `/api/notifications/${targetVipraNotif._id}/read`, null, tokens.WIP_VIPRA);
    assert(ownReadRes.status === 200 && ownReadRes.data.notification.read === true && ownReadRes.data.unreadCount === 0, 'Mark notification read failed');

    // 11d. Bulk Import Sample Template + Mixed Destination Import + Invalid Destination Correction
    const sampleRes = await fetch(`${BASE_URL}/api/inventory/import/sample`, {
      headers: { Authorization: `Bearer ${tokens.FLA}` },
    });
    assert(sampleRes.status === 200, 'Bulk sample download failed');
    const sampleBuf = Buffer.from(await sampleRes.arrayBuffer());
    const sampleWb = new ExcelJS.Workbook();
    await sampleWb.xlsx.load(sampleBuf);
    const sampleHeaders = sampleWb.worksheets[0].getRow(1).values;
    assert(sampleHeaders.includes('Destination'), 'Bulk sample workbook must include Destination column');
    assert(sampleHeaders.includes('PO Number'), 'Bulk sample workbook must include PO Number column');

    // Build mixed-destination workbook (with optional PO Number + one invalid destination)
    const mixWb = new ExcelJS.Workbook();
    const mixSheet = mixWb.addWorksheet('Mixed');
    mixSheet.addRow(['Part Number', 'MPN', 'Tracking ID', 'Program', 'Destination', 'PO Number', 'Tracking Mode', 'Quantity', 'Minimum Stock Threshold', 'Rack', 'Bin', 'Remarks']);
    mixSheet.addRow(['BULK-MIX-1', 'MPN-BM-1', 'TRK-BM-1', 'Skoda', 'WIP PROTO', 'PO-BULK-01', 'QUANTITY', 20, 5, 'Rack A', 'BIN-01', 'Proto bulk item']);
    mixSheet.addRow(['BULK-MIX-2', 'MPN-BM-2', 'TRK-BM-2', '', 'WIP VIPRA', '', 'QUANTITY', 15, 5, 'Rack B', 'BIN-02', 'Default Not Assigned program']);
    mixSheet.addRow(['BULK-MIX-3', 'MPN-BM-3', 'TRK-BM-3', 'Honda', 'BAD_DEST', 'PO-BULK-03', 'QUANTITY', 10, 2, 'Rack C', 'BIN-03', 'Warranty corrected item']);
    const mixBuf = await mixWb.xlsx.writeBuffer();

    const fd = new FormData();
    fd.append('file', new Blob([mixBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'mixed_import.xlsx');
    const previewRes = await apiCall('POST', '/api/inventory/import/preview', fd, tokens.FLA);
    assert(previewRes.status === 200 && previewRes.data.summary.totalRows === 3, 'Preview must parse 3 rows');
    assert(previewRes.data.summary.invalidRows === 1 && previewRes.data.summary.validRows === 2, 'Row 3 with BAD_DEST must fail preview validation');
    const badRow = previewRes.data.allRows.find((r) => r.trackingId === 'TRK-BM-3');
    assert(badRow && !badRow.isValid, 'Row 3 must be invalid prior to destination fix');

    // Simulate user correcting invalid destination inline to WIP WARRANTY before confirm
    badRow.destination = 'WIP WARRANTY';
    badRow.destinationTeam = 'WIP_WARRANTY';
    badRow.errors = [];
    badRow.isValid = true;

    const confirmRes = await apiCall('POST', '/api/inventory/import/confirm', { rows: previewRes.data.allRows, mode: 'SKIP_DUPLICATES' }, tokens.FLA);
    assert(confirmRes.status === 200 && confirmRes.data.summary.imported === 3, `Mixed bulk confirm failed: ${JSON.stringify(confirmRes.data)}`);

    // Re-importing same rows with SKIP_DUPLICATES skips all 3 & creates ZERO duplicate notifications
    const notifCountBeforeDup = (await apiCall('GET', '/api/notifications?limit=100', null, tokens.ADMIN)).data.pagination.totalItems;
    const dupConfirmRes = await apiCall('POST', '/api/inventory/import/confirm', { rows: previewRes.data.allRows, mode: 'SKIP_DUPLICATES' }, tokens.FLA);
    assert(dupConfirmRes.status === 200 && dupConfirmRes.data.summary.skipped === 3 && dupConfirmRes.data.summary.imported === 0, 'Duplicate bulk import must skip all 3');
    const notifCountAfterDup = (await apiCall('GET', '/api/notifications?limit=100', null, tokens.ADMIN)).data.pagination.totalItems;
    assert(notifCountAfterDup === notifCountBeforeDup, 'Duplicate import must never create duplicate notifications');

    // Verify all 3 WIP teams received their specific mixed-import notifications
    const protoAfterMix = await apiCall('GET', '/api/notifications?limit=100', null, tokens.WIP_PROTO);
    const vipraAfterMix = await apiCall('GET', '/api/notifications?limit=100', null, tokens.WIP_VIPRA);
    const warAfterMix = await apiCall('GET', '/api/notifications?limit=100', null, tokens.WIP_WARRANTY);
    assert(protoAfterMix.data.notifications.some((n) => n.partNumber === 'BULK-MIX-1' && n.poNumber === 'PO-BULK-01'), 'PROTO missed mixed bulk notification/PO');
    assert(vipraAfterMix.data.notifications.some((n) => n.partNumber === 'BULK-MIX-2'), 'VIPRA missed mixed bulk notification');
    assert(warAfterMix.data.notifications.some((n) => n.partNumber === 'BULK-MIX-3' && n.poNumber === 'PO-BULK-03'), 'WARRANTY missed mixed bulk notification/PO');
    console.log('[PASS] 11. Destination dropdown, default/custom programs, mixed bulk import, incoming items, and isolated notifications verified.');

    // 12. 4-Team Outward Transfers, Threshold Warnings, PO Number, Idempotency & Newest-First Sorting
    const poPartRes = await apiCall(
      'POST',
      '/api/inventory',
      {
        partNumber: 'PART-4TEAM-PO',
        mpn: 'MPN-4T-01',
        trackingId: 'TRK-4T-999',
        destination: 'WIP PROTO',
        poNumber: 'PO-2026-999',
        quantity: 100,
        minStockThreshold: 25,
        rack: 'Rack A',
        bin: 'BIN-10',
        remarks: '4-Team Outward Master',
      },
      tokens.FLA
    );
    assert(poPartRes.status === 201 && poPartRes.data.item.poNumber === 'PO-2026-999', 'Optional PO Number failed to save');
    const part4Id = poPartRes.data.item._id;

    // Verify newest-first FLA Inventory sorting & pagination
    const flaListPage1 = await apiCall('GET', '/api/inventory?limit=10&page=1', null, tokens.FLA);
    assert(flaListPage1.status === 200 && flaListPage1.data.items[0].trackingId === 'TRK-4T-999', `Newest part must be first in FLA inventory, got ${flaListPage1.data.items[0]?.trackingId}`);
    assert(flaListPage1.data.pagination && flaListPage1.data.pagination.limit === 10, 'Default pagination metadata missing');

    // Outward 1: FLA -> WIP PROTO (40 units -> FLA=60, PROTO=40)
    const idempKey = 'idemp-fla-proto-test-001';
    const flaOutRes = await apiCall(
      'POST',
      '/api/stock/outward',
      {
        inventoryRecordId: part4Id,
        quantity: 40,
        destination: 'WIP_PROTO',
        poNumber: 'PO-2026-999',
        remarks: 'Direct outward to Proto',
        idempotencyKey: idempKey,
      },
      tokens.FLA
    );
    assert(flaOutRes.status === 200 && flaOutRes.data.remainingSourceQuantity === 60, `FLA->PROTO outward failed: ${JSON.stringify(flaOutRes.data)}`);
    assert(flaOutRes.data.destinationBalance?.rack === 'Location Pending', 'Receiving WIP team location must start as Location Pending');

    // Duplicate retry with same idempotencyKey must NOT deduct again
    const dupOutRes = await apiCall(
      'POST',
      '/api/stock/outward',
      {
        inventoryRecordId: part4Id,
        quantity: 40,
        destination: 'WIP_PROTO',
        idempotencyKey: idempKey,
      },
      tokens.FLA
    );
    assert(dupOutRes.status === 200 && dupOutRes.data.alreadyProcessed === true, 'Duplicate outward idempotency must block repeat deduction');
    const flaAvailCheck = await apiCall('GET', `/api/stock/outward/items?q=TRK-4T-999`, null, tokens.FLA);
    assert(flaAvailCheck.data.items[0].availableQuantity === 60, 'FLA balance changed on duplicate retry!');

    // Outward 2: FLA -> WIP VIPRA (25 units -> FLA=35, VIPRA=25)
    const flaToVipra = await apiCall(
      'POST',
      '/api/stock/outward',
      { inventoryRecordId: part4Id, quantity: 25, destination: 'WIP_VIPRA', remarks: 'Direct outward to Vipra' },
      tokens.FLA
    );
    assert(flaToVipra.status === 200 && flaToVipra.data.remainingSourceQuantity === 35, 'FLA->WIP_VIPRA outward failed');

    // Outward 3: FLA -> WIP WARRANTY (15 units -> FLA=20 <= threshold 25, triggers threshold warning, WARRANTY=15)
    const flaToWar = await apiCall(
      'POST',
      '/api/stock/outward',
      { inventoryRecordId: part4Id, quantity: 15, destination: 'WIP_WARRANTY', remarks: 'Direct outward to Warranty' },
      tokens.FLA
    );
    assert(flaToWar.status === 200 && flaToWar.data.remainingSourceQuantity === 20, 'FLA->WIP_WARRANTY outward failed');
    assert(
      flaToWar.data.thresholdWarning && flaToWar.data.thresholdWarning.includes('20') && flaToWar.data.thresholdWarning.includes('25'),
      `Expected threshold warning for remaining 20 <= 25, got: ${flaToWar.data.thresholdWarning}`
    );

    // Block same-team destination, insufficient stock, and WIP sourceTeam spoofing
    const sameTeamRes = await apiCall('POST', '/api/stock/outward', { inventoryRecordId: part4Id, quantity: 5, destination: 'FLA' }, tokens.FLA);
    assert(sameTeamRes.status === 400, `Expected 400 on same-team destination, got ${sameTeamRes.status}`);
    const overQtyRes = await apiCall('POST', '/api/stock/outward', { inventoryRecordId: part4Id, quantity: 999, destination: 'FG_STORE' }, tokens.WIP_PROTO);
    assert(overQtyRes.status === 400, `Expected 400 on insufficient stock, got ${overQtyRes.status}`);
    const spoofSrcRes = await apiCall('POST', '/api/stock/outward', { inventoryRecordId: part4Id, quantity: 5, sourceTeam: 'FLA', destination: 'FG_STORE' }, tokens.WIP_PROTO);
    assert(spoofSrcRes.status === 403, `Expected 403 when WIP spoofs sourceTeam FLA, got ${spoofSrcRes.status}`);

    // WIP VIPRA (has 25) -> FG Store (issues 10 -> VIPRA=15, FG_STORE=10)
    const vipraToFg = await apiCall(
      'POST',
      '/api/stock/outward',
      {
        inventoryRecordId: part4Id,
        quantity: 10,
        destination: 'FG_STORE',
        supplierName: 'Valeo Vipra Supplier',
        supplierLocation: 'Chennai, TN',
        remarks: 'Vipra dispatch to FG Store',
      },
      tokens.WIP_VIPRA
    );
    assert(vipraToFg.status === 200 && vipraToFg.data.remainingSourceQuantity === 15, 'WIP_VIPRA->FG_STORE outward failed');

    // Outward 4: WIP WARRANTY (has 15) -> FG Store (issues 10 -> WARRANTY=5, FG_STORE=20, FLA unchanged at 20)
    const warToFgStore = await apiCall(
      'POST',
      '/api/stock/outward',
      {
        inventoryRecordId: part4Id,
        quantity: 10,
        destination: 'FG_STORE',
        supplierName: 'Continental Automotive',
        supplierLocation: 'Bengaluru, Karnataka',
        remarks: 'Warranty return dispatch to FG Store',
      },
      tokens.WIP_WARRANTY
    );
    assert(warToFgStore.status === 200 && warToFgStore.data.remainingSourceQuantity === 5, 'WIP_WARRANTY->FG_STORE outward failed');
    assert(warToFgStore.data.transaction?.supplierName === 'Continental Automotive', 'Supplier Name must persist on Outward transaction');
    assert(warToFgStore.data.transaction?.supplierLocation === 'Bengaluru, Karnataka', 'Supplier Location must persist on Outward transaction');

    // Verify FLA received notification for both WIP_VIPRA and WIP_WARRANTY -> FG_STORE outward, WITHOUT increasing FLA inventory
    const flaNotifsAfterFg = await apiCall('GET', '/api/notifications?limit=100', null, tokens.FLA);
    assert(
      flaNotifsAfterFg.data.notifications.some(
        (n) =>
          n.recipientTeam === 'FLA' &&
          n.title === 'Stock Outward to FG Store' &&
          n.destinationTeam === 'FG_STORE' &&
          n.destinationTeamLabel === 'FG Store' &&
          n.partNumber === 'PART-4TEAM-PO' &&
          n.createdByTeam === 'WIP_WARRANTY' &&
          n.supplierName === 'Continental Automotive' &&
          n.supplierLocation === 'Bengaluru, Karnataka' &&
          n.transactionId === warToFgStore.data.transaction?.transactionId
      ),
      'FLA must receive Stock Outward to FG Store notification for WIP_WARRANTY -> FG_STORE outward'
    );
    assert(
      flaNotifsAfterFg.data.notifications.some(
        (n) =>
          n.recipientTeam === 'FLA' &&
          n.title === 'Stock Outward to FG Store' &&
          n.createdByTeam === 'WIP_VIPRA' &&
          n.supplierName === 'Valeo Vipra Supplier' &&
          n.transactionId === vipraToFg.data.transaction?.transactionId
      ),
      'FLA must receive Stock Outward to FG Store notification for WIP_VIPRA -> FG_STORE outward'
    );
    const flaAvailAfterFg = await apiCall('GET', `/api/stock/outward/items?q=TRK-4T-999`, null, tokens.FLA);
    assert(flaAvailAfterFg.data.items[0]?.availableQuantity === 20, `FLA stock must remain 20 after WIP->FG_STORE (no fake stock receipt), got ${flaAvailAfterFg.data.items[0]?.availableQuantity}`);
    const vipraOutItems = await apiCall('GET', '/api/stock/outward/items?q=TRK-4T-999', null, tokens.WIP_VIPRA);
    assert(vipraOutItems.data.items[0]?.availableQuantity === 15, `Expected WIP_VIPRA stock 15, got ${vipraOutItems.data.items[0]?.availableQuantity}`);
    const warOutItems = await apiCall('GET', '/api/stock/outward/items?q=TRK-4T-999', null, tokens.WIP_WARRANTY);
    assert(warOutItems.data.items[0]?.availableQuantity === 5, `Expected WIP_WARRANTY stock 5, got ${warOutItems.data.items[0]?.availableQuantity}`);

    // Verify pagination across Incoming & IssueHistory & Notifications
    const incomingPaged = await apiCall('GET', '/api/team-inventory/incoming?page=1&limit=10', null, tokens.WIP_PROTO);
    assert(incomingPaged.status === 200 && incomingPaged.data.pagination?.limit === 10, 'Incoming items endpoint must return pagination');
    const historyCheck = await apiCall('GET', '/api/issue-history?q=TRK-4T-999&limit=10', null, tokens.ADMIN);
    assert(historyCheck.status === 200 && historyCheck.data.issues.length === 5, `Expected all 5 transfer issue records across teams, got ${historyCheck.data.issues.length}`);

    console.log('[PASS] 12. 4-team Outward transfers, threshold warnings, optional PO, idempotency, newest-first sorting & FLA notifications verified.');

    // -------------------------------------------------------------------------
    // 13. My Transactions (INWARD/OUTWARD deduped), NO PARTIALLY_ISSUED, lastInwardDate sort
    // -------------------------------------------------------------------------
    for (const [roleKey, expectedMin] of [
      ['FLA', 4],
      ['WIP_PROTO', 1],
      ['WIP_VIPRA', 2],
      ['WIP_WARRANTY', 2],
    ]) {
      const txRes = await apiCall('GET', '/api/stock/transactions?q=TRK-4T-999&limit=50', null, tokens[roleKey]);
      assert(txRes.status === 200, `${roleKey} /api/stock/transactions failed: ${txRes.status}`);
      const rows = txRes.data.transactions || [];
      assert(rows.length >= expectedMin, `Expected >=${expectedMin} rows for ${roleKey}, got ${rows.length}`);
      const seenTransfers = new Set();
      for (const r of rows) {
        assert(
          r.type === 'INWARD' || r.type === 'OUTWARD',
          `${roleKey} transaction exposed disallowed type ${r.type} (expected ONLY INWARD or OUTWARD)`
        );
        if (r.transferId) {
          assert(!seenTransfers.has(r.transferId), `Duplicate transfer row ${r.transferId} for ${roleKey}`);
          seenTransfers.add(r.transferId);
        }
      }
      if (roleKey !== 'FLA') {
        const teamTxRes = await apiCall('GET', '/api/team-inventory/transfers?q=TRK-4T-999&limit=50', null, tokens[roleKey]);
        assert(teamTxRes.status === 200, `${roleKey} /api/team-inventory/transfers failed`);
        const tRows = teamTxRes.data.transactions || [];
        const minTeamExpected = roleKey === 'WIP_PROTO' ? 1 : 2;
        assert(tRows.length >= minTeamExpected, `Expected >=${minTeamExpected} deduped team transfers for ${roleKey}, got ${tRows.length}`);
        const seenTeamTf = new Set();
        for (const tr of tRows) {
          assert(tr.type === 'INWARD' || tr.type === 'OUTWARD', `${roleKey} transfer exposed type ${tr.type}`);
          if (tr.transferId) {
            assert(!seenTeamTf.has(tr.transferId), `Duplicate transferId ${tr.transferId} in /transfers for ${roleKey}`);
            seenTeamTf.add(tr.transferId);
          }
        }
      }
    }

    // Verify request workflow never produces PARTIALLY_ISSUED on partial bulk issue
    const olderPart = flaListPage1.data.items.find((it) => it._id !== part4Id);
    assert(olderPart, 'Expected an older inventory item on FLA page 1');
    const twoItemBulkRes = await apiCall(
      'POST',
      '/api/requests/bulk',
      {
        items: [
          { inventoryRecordId: part4Id, requestedQuantity: 2, purpose: 'Bulk Item 1' },
          { inventoryRecordId: olderPart._id, requestedQuantity: 2, purpose: 'Bulk Item 2' },
        ],
      },
      tokens.WIP_PROTO
    );
    assert(twoItemBulkRes.status === 201, 'Two-item bulk request failed');
    const twoBulkId = twoItemBulkRes.data.request._id;
    await apiCall('PATCH', `/api/requests/${twoBulkId}/accept`, {}, tokens.FLA);

    // Issue only item 1 -> completed item becomes ISSUED, unissued stays ACCEPTED, parent stays ACCEPTED (never PARTIALLY_ISSUED)
    const item1IssueRes = await apiCall(
      'POST',
      `/api/requests/${twoBulkId}/issue`,
      { items: [{ itemId: twoItemBulkRes.data.request.items[0]._id, issueQuantity: 2 }] },
      tokens.FLA
    );
    assert(item1IssueRes.status === 200, `Partial bulk item issue failed: ${JSON.stringify(item1IssueRes.data)}`);
    assert(
      item1IssueRes.data.request.status === 'ACCEPTED',
      `Expected parent status ACCEPTED (never PARTIALLY_ISSUED), got ${item1IssueRes.data.request.status}`
    );
    assert(
      item1IssueRes.data.request.items[0].status === 'ISSUED',
      `Expected issued item status ISSUED, got ${item1IssueRes.data.request.items[0].status}`
    );
    assert(
      item1IssueRes.data.request.items[1].status === 'ACCEPTED',
      `Expected unissued item status ACCEPTED, got ${item1IssueRes.data.request.items[1].status}`
    );

    const reqListCheck = await apiCall('GET', '/api/requests?limit=10', null, tokens.FLA);
    assert(
      reqListCheck.status === 200 && reqListCheck.data.statusCounts.PARTIALLY_ISSUED === undefined,
      'statusCounts must not contain PARTIALLY_ISSUED'
    );

    // Verify additional inward stock on an older item moves it to the top of FLA page 1
    await new Promise((r) => setTimeout(r, 20));
    const addInwardRes = await apiCall(
      'POST',
      '/api/stock/inward',
      { inventoryRecordId: olderPart._id, quantity: 3, remarks: 'Re-inward sort verification' },
      tokens.FLA
    );
    assert(addInwardRes.status === 200 || addInwardRes.status === 201, `Additional inward failed: ${addInwardRes.status}`);
    const flaSortedAfterInward = await apiCall('GET', '/api/inventory?limit=5&page=1', null, tokens.FLA);
    assert(
      flaSortedAfterInward.data.items[0]._id === olderPart._id,
      `Expected recently inwarded item ${olderPart.partNumber} first on page 1, got ${flaSortedAfterInward.data.items[0]?.partNumber}`
    );
    const flaSortedPage2 = await apiCall('GET', '/api/inventory?limit=5&page=2', null, tokens.FLA);
    assert(
      flaSortedPage2.status === 200 &&
        flaSortedPage2.data.items.length > 0 &&
        !flaSortedPage2.data.items.some((p2) => p2._id === olderPart._id),
      'Page 2 must remain properly sorted and disjoint from newly inwarded page 1 top item'
    );

    // Verify Master Inventory Catalog (/api/team-inventory/consolidated & /api/team-inventory?team=FLA)
    // ALWAYS places newly inwarded component (VIN 23) first even when UI sends date-only inwardDate ("YYYY-MM-DD")
    const todayDateOnly = new Date().toISOString().split('T')[0];
    await new Promise((r) => setTimeout(r, 20));
    const vin23Res = await apiCall(
      'POST',
      '/api/inventory',
      {
        partNumber: 'VIN 23',
        mpn: 'MPN-VIN-23',
        trackingId: 'TRK-VIN-23',
        program: 'Tata',
        destination: 'WIP PROTO',
        quantity: 25,
        minStockThreshold: 5,
        rack: 'Rack A',
        bin: 'BIN-23',
        inwardDate: todayDateOnly,
      },
      tokens.FLA
    );
    assert(vin23Res.status === 201, `Creating VIN 23 failed: ${JSON.stringify(vin23Res.data)}`);
    const vin23Id = vin23Res.data.item._id;

    for (const ep of [
      '/api/inventory?limit=5&page=1',
      '/api/team-inventory/consolidated?limit=5&page=1',
      '/api/team-inventory?team=FLA&includeZero=true&limit=5&page=1',
    ]) {
      const r = await apiCall('GET', ep, null, tokens.FLA);
      assert(r.status === 200 && r.data.items?.length > 0, `${ep} failed`);
      const firstPart = ep.includes('consolidated') || ep.startsWith('/api/inventory')
        ? r.data.items[0].partNumber
        : r.data.items[0].inventoryRecord?.partNumber;
      assert(firstPart === 'VIN 23', `Expected VIN 23 first on ${ep}, got ${firstPart}`);
    }

    // Inward another component alphabetically BEFORE VIN 23 -> still must appear ABOVE VIN 23!
    await new Promise((r) => setTimeout(r, 20));
    const aaaAfterRes = await apiCall(
      'POST',
      '/api/inventory',
      {
        partNumber: 'AAA-SORT-CHECK',
        mpn: 'MPN-AAA-SORT',
        trackingId: 'TRK-AAA-SORT',
        program: 'Tata',
        destination: 'WIP VIPRA',
        quantity: 12,
        minStockThreshold: 3,
        rack: 'Rack B',
        bin: 'BIN-02',
        inwardDate: todayDateOnly,
      },
      tokens.FLA
    );
    assert(aaaAfterRes.status === 201, 'Creating AAA-SORT-CHECK failed');

    for (const ep of [
      '/api/inventory?limit=5&page=1',
      '/api/team-inventory/consolidated?limit=5&page=1',
      '/api/team-inventory?team=FLA&includeZero=true&limit=5&page=1',
    ]) {
      const r = await apiCall('GET', ep, null, tokens.FLA);
      const p0 = ep.includes('team-inventory?team=FLA') ? r.data.items[0].inventoryRecord?.partNumber : r.data.items[0].partNumber;
      const p1 = ep.includes('team-inventory?team=FLA') ? r.data.items[1].inventoryRecord?.partNumber : r.data.items[1].partNumber;
      assert(p0 === 'AAA-SORT-CHECK' && p1 === 'VIN 23', `Expected [AAA-SORT-CHECK, VIN 23] on ${ep}, got [${p0}, ${p1}]`);
    }

    // Re-inward VIN 23 -> VIN 23 jumps back to row 0 above AAA-SORT-CHECK on all 3 endpoints!
    await new Promise((r) => setTimeout(r, 20));
    const reInwardVin = await apiCall(
      'POST',
      '/api/stock/inward',
      { inventoryRecordId: vin23Id, quantity: 5, remarks: 'Re-inward VIN 23 to top', inwardDate: todayDateOnly },
      tokens.FLA
    );
    assert(reInwardVin.status === 201, 'Re-inward VIN 23 failed');

    for (const ep of [
      '/api/inventory?limit=5&page=1',
      '/api/team-inventory/consolidated?limit=5&page=1',
      '/api/team-inventory?team=FLA&includeZero=true&limit=5&page=1',
    ]) {
      const r = await apiCall('GET', ep, null, tokens.FLA);
      const p0 = ep.includes('team-inventory?team=FLA') ? r.data.items[0].inventoryRecord?.partNumber : r.data.items[0].partNumber;
      const p1 = ep.includes('team-inventory?team=FLA') ? r.data.items[1].inventoryRecord?.partNumber : r.data.items[1].partNumber;
      assert(p0 === 'VIN 23' && p1 === 'AAA-SORT-CHECK', `Expected [VIN 23, AAA-SORT-CHECK] after re-inward on ${ep}, got [${p0}, ${p1}]`);
    }

    // Check consolidated Page 2 ordering by lastInwardDate desc and search preservation
    const consP1 = await apiCall('GET', '/api/team-inventory/consolidated?limit=5&page=1', null, tokens.FLA);
    const consP2 = await apiCall('GET', '/api/team-inventory/consolidated?limit=5&page=2', null, tokens.FLA);
    assert(consP2.status === 200 && consP2.data.items.length > 0, 'Consolidated page 2 must return remaining items');
    const lastP1Date = new Date(consP1.data.items[consP1.data.items.length - 1].lastInwardDate).getTime();
    const firstP2Date = new Date(consP2.data.items[0].lastInwardDate).getTime();
    assert(lastP1Date >= firstP2Date, `Consolidated page 2 newest (${firstP2Date}) exceeded page 1 oldest (${lastP1Date})`);
    const filteredCons = await apiCall('GET', '/api/team-inventory/consolidated?program=Tata&limit=10&page=1', null, tokens.FLA);
    assert(
      filteredCons.data.items[0].partNumber === 'VIN 23' && filteredCons.data.items[1].partNumber === 'AAA-SORT-CHECK',
      'Filtered consolidated results must preserve newest-first lastInwardDate order'
    );

    console.log('[PASS] 13. INWARD/OUTWARD dedup, no PARTIALLY_ISSUED, and VIN 23 newest-first sorting across all FLA APIs verified.');

    // -------------------------------------------------------------------------
    // 14. Outward Timestamp Accuracy (UTC->IST, no 5:30AM midnight) & Stock by Program
    // -------------------------------------------------------------------------
    const dashBefore = await apiCall('GET', '/api/dashboard/summary', null, tokens.FLA);
    assert(dashBefore.status === 200 && Array.isArray(dashBefore.data.stockByProgram), 'FLA dashboard must return stockByProgram');
    const progMapBefore = new Map(dashBefore.data.stockByProgram.map((p) => [p._id, p.totalQuantity]));
    assert(progMapBefore.has('Not Assigned'), 'Stock by Program must include Not Assigned');
    assert(progMapBefore.get('Royal Enfield') === 0, `Expected zero-stock Royal Enfield = 0, got ${progMapBefore.get('Royal Enfield')}`);
    for (const p of dashBefore.data.stockByProgram) {
      assert(typeof p.totalQuantity === 'number' && !Number.isNaN(p.totalQuantity), `Program ${p._id} missing numeric totalQuantity`);
    }

    // Create item with a custom program ("Bajaj Custom EV") + qty 40, verify dashboard updates
    const dashCustomProgPart = await apiCall(
      'POST',
      '/api/inventory',
      {
        partNumber: 'PART-DASH-CUSTOM',
        mpn: 'MPN-DASH-C1',
        trackingId: 'TRK-DASH-C1',
        program: 'Custom',
        customProgram: 'Bajaj Custom EV',
        destination: 'WIP PROTO',
        quantity: 40,
        minStockThreshold: 5,
        rack: 'Rack A',
        bin: 'BIN-01',
      },
      tokens.FLA
    );
    assert(dashCustomProgPart.status === 201, 'Creating custom program part failed');
    const dashAfterIn = await apiCall('GET', '/api/dashboard/summary', null, tokens.FLA);
    const customEntryAfterIn = dashAfterIn.data.stockByProgram.find((p) => p._id === 'Bajaj Custom EV');
    assert(customEntryAfterIn && customEntryAfterIn.totalQuantity === 40, `Expected Bajaj Custom EV = 40, got ${customEntryAfterIn?.totalQuantity}`);

    // Snapshot historical txn TXN-INW-VTS01 timestamp before outward
    const histTxBefore = await apiCall('GET', '/api/stock/transactions?q=TXN-INW-VTS01&limit=5', null, tokens.ADMIN);
    const histDateBefore = histTxBefore.data.transactions[0]?.transactionDate;

    // Outward 12 units WITH spoofed date-only outwardDate -> backend must store actual current UTC time (NOT 00:00:00Z / 5:30AM IST)
    const callStartedMs = Date.now();
    const outTimeRes = await apiCall(
      'POST',
      '/api/stock/outward',
      {
        inventoryRecordId: dashCustomProgPart.data.item._id,
        quantity: 12,
        destination: 'WIP_PROTO',
        outwardDate: '2025-01-01',
        remarks: 'Timestamp & program bar check',
      },
      tokens.FLA
    );
    assert(outTimeRes.status === 200, `Outward failed: ${JSON.stringify(outTimeRes.data)}`);
    const srcTxDate = new Date(outTimeRes.data.transaction.transactionDate);
    const dstTxDate = new Date(outTimeRes.data.transferInTransaction.transactionDate);
    assert(
      srcTxDate.getTime() === dstTxDate.getTime(),
      `Outward (${srcTxDate.toISOString()}) and Transfer-In (${dstTxDate.toISOString()}) timestamps must match identically`
    );
    assert(
      Math.abs(srcTxDate.getTime() - callStartedMs) < 15000,
      `Outward timestamp (${srcTxDate.toISOString()}) did not use current server UTC time`
    );

    // Dashboard Stock by Program decreases strictly by 12 -> 28 FLA units (not mixing WIP PROTO's 12 units!)
    const dashAfterOut = await apiCall('GET', '/api/dashboard/summary', null, tokens.FLA);
    const customEntryAfterOut = dashAfterOut.data.stockByProgram.find((p) => p._id === 'Bajaj Custom EV');
    assert(
      customEntryAfterOut && customEntryAfterOut.totalQuantity === 28,
      `Expected FLA Bajaj Custom EV = 28 after 12 outward (no WIP mixing), got ${customEntryAfterOut?.totalQuantity}`
    );

    // Verify historical txn untouched
    const histTxAfter = await apiCall('GET', '/api/stock/transactions?q=TXN-INW-VTS01&limit=5', null, tokens.ADMIN);
    assert(histTxAfter.data.transactions[0]?.transactionDate === histDateBefore, 'Historical transaction timestamp must remain unchanged');

    console.log('[PASS] 14. Outward UTC/IST timestamps & FLA Stock by Program aggregation verified.');

    // -------------------------------------------------------------------------
    // 15. Read-Notification 7-Day Auto-Deletion (Unread Preserved Forever)
    // -------------------------------------------------------------------------
    const { ensureDemoInitialized, newObjectId: makeDemoId } = require('./src/demo/demoStore');
    const demoStoreRef = ensureDemoInitialized();
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);

    const expiredReadId = makeDemoId();
    const recentReadId = makeDemoId();
    const oldUnreadId = makeDemoId();

    demoStoreRef.notifications.push(
      {
        _id: expiredReadId,
        recipientTeam: 'WIP_PROTO',
        recipientTeamLabel: 'WIP PROTO',
        title: 'Expired Read Notif',
        message: 'Read 8 days ago - must auto delete',
        partNumber: 'NOTIF-EXP-8D',
        read: true,
        readAt: eightDaysAgo,
        createdAt: fifteenDaysAgo,
        updatedAt: eightDaysAgo,
      },
      {
        _id: recentReadId,
        recipientTeam: 'WIP_PROTO',
        recipientTeamLabel: 'WIP PROTO',
        title: 'Recent Read Notif',
        message: 'Read 2 days ago - must stay',
        partNumber: 'NOTIF-KEEP-2D',
        read: true,
        readAt: twoDaysAgo,
        createdAt: fifteenDaysAgo,
        updatedAt: twoDaysAgo,
      },
      {
        _id: oldUnreadId,
        recipientTeam: 'WIP_PROTO',
        recipientTeamLabel: 'WIP PROTO',
        title: 'Old Unread Notif',
        message: 'Unread 15 days ago - must stay until read',
        partNumber: 'NOTIF-UNREAD-15D',
        read: false,
        readAt: null,
        createdAt: fifteenDaysAgo,
        updatedAt: fifteenDaysAgo,
      }
    );

    const notifCheckRes = await apiCall('GET', '/api/notifications?limit=100', null, tokens.WIP_PROTO);
    assert(notifCheckRes.status === 200 && notifCheckRes.data.readRetentionDays === 7, 'Expected readRetentionDays === 7');
    const returnedNotifIds = new Set((notifCheckRes.data.notifications || []).map((n) => String(n._id)));
    assert(!returnedNotifIds.has(String(expiredReadId)), 'Notification read >7 days ago must be automatically deleted');
    assert(returnedNotifIds.has(String(recentReadId)), 'Notification read 2 days ago must be retained');
    assert(returnedNotifIds.has(String(oldUnreadId)), 'Unread notification must never be auto-deleted regardless of age');

    console.log('[PASS] 15. Read notifications auto-delete after 7 days while unread alerts stay intact.');

    // -------------------------------------------------------------------------
    // 16. Request Cancellation Workflow, RBAC & FLA Notification Isolation
    // -------------------------------------------------------------------------
    const cxlPartRes = await apiCall(
      'POST',
      '/api/inventory',
      {
        partNumber: 'DEMO-CXL-PART',
        mpn: 'MPN-CXL-01',
        trackingId: 'TRK-DEMO-CXL-01',
        destination: 'WIP PROTO',
        program: 'Skoda',
        quantity: 50,
        minStockThreshold: 5,
        rack: 'Rack A',
        bin: 'BIN-11',
      },
      tokens.FLA
    );
    assert(cxlPartRes.status === 201, 'Created part for DEMO cancellation check');
    const cxlPart = cxlPartRes.data.item;

    const cxlReqRes = await apiCall(
      'POST',
      '/api/requests',
      { inventoryRecordId: cxlPart._id, requestedQuantity: 7, requiredDate: '2026-12-30', purpose: 'Cancel verify' },
      tokens.WIP_PROTO
    );
    assert(cxlReqRes.status === 201, 'WIP_PROTO created request for DEMO cancellation check');
    const cxlReq = cxlReqRes.data.request;

    const cxlAcceptRes = await apiCall('PATCH', `/api/requests/${cxlReq._id}/accept`, {}, tokens.FLA);
    assert(cxlAcceptRes.status === 200 && cxlAcceptRes.data.request.status === 'ACCEPTED', 'FLA accepted request before cancel');

    const flaTryCancel = await apiCall('PATCH', `/api/requests/${cxlReq._id}/cancel`, { cancellationReason: 'FLA attempt' }, tokens.FLA);
    assert(flaTryCancel.status === 403, 'FLA cannot cancel WIP team request (403)');

    const crossTryCancel = await apiCall('PATCH', `/api/requests/${cxlReq._id}/cancel`, { cancellationReason: 'Vipra attempt' }, tokens.WIP_VIPRA);
    assert(crossTryCancel.status === 403, 'Cross-team cancellation blocked (403)');

    const okCancel = await apiCall('PATCH', `/api/requests/${cxlReq._id}/cancel`, { cancellationReason: 'Prototype design updated' }, tokens.WIP_PROTO);
    assert(okCancel.status === 200 && okCancel.data.request.status === 'CANCELLED' && okCancel.data.request.cancellationReason === 'Prototype design updated', 'WIP_PROTO cancelled unissued ACCEPTED request');

    const dupCancel = await apiCall('PATCH', `/api/requests/${cxlReq._id}/cancel`, {}, tokens.WIP_PROTO);
    assert(dupCancel.status === 400, 'Duplicate cancellation rejected (400)');

    const stockAfterCxl = await apiCall('GET', `/api/availability?q=${cxlPart.trackingId}`, null, tokens.FLA);
    assert(stockAfterCxl.data.items[0].availableQuantity === 50, 'FLA stock remained unchanged (50) after cancellation');

    const flaCxlNotif = await apiCall('GET', `/api/notifications?q=${encodeURIComponent(cxlReq.requestId)}&limit=10`, null, tokens.FLA);
    assert(
      (flaCxlNotif.data.notifications || []).some((n) => n.type === 'REQUEST_CANCELLED' && n.message.includes(cxlReq.requestId)),
      'FLA received cancellation notification'
    );

    console.log('[PASS] 16. Request cancellation RBAC, stock preservation, and FLA notifications verified.');

    // -------------------------------------------------------------------------
    // 17. FLA Inward Creation & Edit Parity (Supplier Name, Optional Tracking ID, FG-K/L/M Racks, Authoritative Date)
    // -------------------------------------------------------------------------
    const spoofedPastDate = '2020-01-15';
    const beforeCreateTs = Date.now();
    const noTrkRes1 = await apiCall(
      'POST',
      '/api/inventory',
      {
        partNumber: 'DEMO-NOTRK-1',
        mpn: 'MPN-NT-1',
        supplierName: 'Bosch India Pvt Ltd',
        poNumber: 'PO-SUP-101',
        destination: 'WIP PROTO',
        program: 'Skoda',
        quantity: 25,
        minStockThreshold: 5,
        rack: 'FG-K Rack',
        bin: 'FGK-01',
        inwardDate: spoofedPastDate,
      },
      tokens.FLA
    );
    assert(noTrkRes1.status === 201 && noTrkRes1.data.success, 'Created part without Tracking ID and with Supplier Name on FG-K Rack');
    const createdNoTrk1 = noTrkRes1.data.item;
    assert(createdNoTrk1.trackingId === '', 'Optional Tracking ID stays empty without fake generation');
    assert(createdNoTrk1.supplierName === 'Bosch India Pvt Ltd', 'Supplier Name saved accurately');
    assert(createdNoTrk1.poNumber === 'PO-SUP-101', 'Optional PO Number saved accurately');
    assert(createdNoTrk1.rack === 'FG-K RACK' && createdNoTrk1.bin === 'FGK-01', 'FG-K Rack and Bin saved cleanly');
    assert(
      new Date(createdNoTrk1.lastInwardDate).getTime() >= beforeCreateTs - 5000 &&
        !String(createdNoTrk1.lastInwardDate).startsWith('2020-01-15'),
      'Backend ignored spoofed client inwardDate and used authoritative current timestamp'
    );

    // Second creation WITHOUT Tracking ID must also succeed (no uniqueness collision on empty string)
    const noTrkRes2 = await apiCall(
      'POST',
      '/api/inventory',
      {
        partNumber: 'DEMO-NOTRK-2',
        mpn: 'MPN-NT-2',
        supplierName: 'Continental Automotive',
        destination: 'WIP VIPRA',
        program: 'Tata',
        quantity: 12,
        minStockThreshold: 3,
        rack: 'FG-L Rack',
        bin: 'FGL-01',
      },
      tokens.FLA
    );
    assert(noTrkRes2.status === 201 && noTrkRes2.data.item.trackingId === '', 'Second part without Tracking ID created on FG-L Rack without collision');
    assert(noTrkRes1.data.item.barcode !== noTrkRes2.data.item.barcode, 'System-generated barcodes remain strictly unique');

    // FG-M Rack accepted for FLA, NOT present in WIP teams' storage location configs
    const fgmRes = await apiCall(
      'POST',
      '/api/inventory',
      {
        partNumber: 'DEMO-FGM-1',
        mpn: 'MPN-FGM-1',
        supplierName: 'Denso Corp',
        destination: 'WIP WARRANTY',
        program: 'Honda',
        quantity: 8,
        minStockThreshold: 2,
        rack: 'FG-M Rack',
        bin: 'FGM-01',
      },
      tokens.FLA
    );
    assert(fgmRes.status === 201 && fgmRes.data.item.rack === 'FG-M RACK', 'FG-M Rack accepted in FLA Inward');

    for (const wipRole of ['WIP_PROTO', 'WIP_VIPRA', 'WIP_WARRANTY']) {
      const wipLocRes = await apiCall('GET', `/api/team-locations?team=${wipRole}`, null, tokens[wipRole]);
      const rackNames = (wipLocRes.data.racks || []).map((r) => String(r.name || '').toUpperCase());
      assert(
        !rackNames.some((n) => n.startsWith('FG-')),
        `Other team (${wipRole}) must NOT receive FLA FG-K/L/M rack additions`
      );
    }

    // Verify Inward filter availableBins narrows by selected rack
    const binFilterRes = await apiCall('GET', '/api/inventory?rack=FG-K%20Rack&limit=5', null, tokens.FLA);
    assert(
      binFilterRes.status === 200 &&
        Array.isArray(binFilterRes.data.filters?.availableBins) &&
        binFilterRes.data.filters.availableBins.includes('FGK-01') &&
        !binFilterRes.data.filters.availableBins.includes('FGL-01'),
      'Inward availableBins filters cleanly according to selected Rack'
    );

    // Edit metadata test: preserves stock quantity, barcode, and lastInwardDate while updating Supplier, Part, MPN, Tracking ID, Rack/Bin
    const origBarcode = createdNoTrk1.barcode;
    const origInwardDate = createdNoTrk1.lastInwardDate;
    const badStockEdit = await apiCall(
      'PATCH',
      `/api/inventory/${createdNoTrk1._id}`,
      { availableQuantity: 999 },
      tokens.FLA
    );
    assert(badStockEdit.status === 400, 'Direct availableQuantity tampering rejected during Edit');

    const editOkRes = await apiCall(
      'PATCH',
      `/api/inventory/${createdNoTrk1._id}`,
      {
        partNumber: 'DEMO-NOTRK-1-EDITED',
        mpn: 'MPN-NT-1-ED',
        supplierName: 'Bosch Updated Supplier',
        poNumber: 'PO-UPD-202',
        trackingId: '',
        program: 'Mahindra',
        destination: 'WIP VIPRA',
        rack: 'FG-L Rack',
        bin: 'FGL-02',
        minStockThreshold: 9,
        remarks: 'Updated via Edit parity test',
        inwardDate: '2019-05-01',
        barcode: 'FAKE-BC-999',
      },
      tokens.FLA
    );
    assert(editOkRes.status === 200 && editOkRes.data.success, 'Edit Part Form PATCH updated full metadata');
    const editedItem = editOkRes.data.item;
    assert(
      editedItem.partNumber === 'DEMO-NOTRK-1-EDITED' &&
        editedItem.supplierName === 'Bosch Updated Supplier' &&
        editedItem.poNumber === 'PO-UPD-202' &&
        editedItem.trackingId === '' &&
        editedItem.rack === 'FG-L RACK' &&
        editedItem.bin === 'FGL-02' &&
        editedItem.minStockThreshold === 9,
      'Edited fields persisted accurately'
    );
    assert(
      editedItem.availableQuantity === 25 &&
        editedItem.barcode === origBarcode &&
        String(editedItem.lastInwardDate) === String(origInwardDate),
      'Edit preserved Available Quantity (25), System Barcode, and Inward Date'
    );

    // Bulk Excel import without Tracking ID + Supplier Name + FG-K Rack
    const optTrkWb = new ExcelJS.Workbook();
    const optTrkWs = optTrkWb.addWorksheet('OptionalTrk');
    optTrkWs.addRow(['Part Number', 'MPN', 'Supplier Name', 'Tracking ID', 'Program', 'Destination', 'PO Number', 'Tracking Mode', 'Quantity', 'Minimum Stock Threshold', 'Rack', 'Bin', 'Remarks']);
    optTrkWs.addRow(['BULK-NOTRK-1', 'MPN-BNT-1', 'Aptiv India', '', 'Skoda', 'WIP PROTO', 'PO-BNT-1', 'QUANTITY', 14, 4, 'FG-K Rack', 'BIN-01', 'No tracking ID']);
    optTrkWs.addRow(['BULK-NOTRK-2', 'MPN-BNT-2', 'Marelli', '', 'Tata', 'WIP VIPRA', '', 'QUANTITY', 18, 5, 'FG-M Rack', 'BIN-02', 'Second no tracking ID']);
    const optBuf = Buffer.from(await optTrkWb.xlsx.writeBuffer());
    const optFd = new FormData();
    optFd.append('file', new Blob([optBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'opt_trk.xlsx');
    const optPrevRes = await apiCall('POST', '/api/inventory/import/preview', optFd, tokens.FLA);
    assert(
      optPrevRes.status === 200 && optPrevRes.data.summary.validRows === 2 && optPrevRes.data.summary.invalidRows === 0,
      'Excel bulk import preview accepts rows without Tracking ID + Supplier Name + FG-K/M Racks'
    );
    const optConfRes = await apiCall(
      'POST',
      '/api/inventory/import/confirm',
      { rows: optPrevRes.data.allRows, mode: 'SKIP_DUPLICATES' },
      tokens.FLA
    );
    assert(
      optConfRes.status === 200 && optConfRes.data.summary.imported === 2,
      'Excel bulk import created both components without Tracking ID and with unique barcodes'
    );

    console.log('[PASS] 17. FLA Inward Creation/Edit parity, Supplier Name, optional Tracking ID, FG-K/L/M Racks, and IST timestamp verified.');

    // -------------------------------------------------------------------------
    // 18. PROTO 6 Racks + Bin Labels, WIP Outward Destinations (FG_STORE), Supplier Info & Isolation
    // -------------------------------------------------------------------------
    // A. PROTO exact 6 racks (Proto E..J Rack) + Rack-filtered Pins + 'Bin' validation text
    const protoLocsRes = await apiCall('GET', '/api/team-locations?team=WIP_PROTO', null, tokens.WIP_PROTO);
    assert(protoLocsRes.status === 200, 'Failed to fetch WIP_PROTO locations');
    const protoRackNames = (protoLocsRes.data.racks || []).map((r) => r.name);
    const expectedProtoRacks = [
      'Proto E Rack',
      'Proto F Rack',
      'Proto G Rack',
      'Proto H Rack',
      'Proto I Rack',
      'Proto J Rack',
    ];
    for (const rName of expectedProtoRacks) {
      assert(protoRackNames.includes(rName), `Missing expected PROTO rack '${rName}'`);
    }
    assert(!protoRackNames.includes('PROTO-RACK-1') && !protoRackNames.includes('PROTO-RACK-2'), 'Legacy starter PROTO racks must be replaced');

    // Assign Proto E Rack / BIN-02 to WIP_PROTO's PART-4TEAM-PO balance, then verify Rack-filtered Bin list
    const protoPartBalRes = await apiCall('GET', `/api/team-inventory?q=${encodeURIComponent('PART-4TEAM-PO')}`, null, tokens.WIP_PROTO);
    const protoPartBalId = protoPartBalRes.data.items?.[0]?._id;
    assert(protoPartBalId, 'Expected WIP_PROTO PART-4TEAM-PO balance for location filter test');
    const protoAssignRes = await apiCall(
      'PATCH',
      `/api/team-inventory/${protoPartBalId}/assign-location`,
      { rack: 'Proto E Rack', pin: 'BIN-02' },
      tokens.WIP_PROTO
    );
    assert(
      protoAssignRes.status === 200 && /bin/i.test(protoAssignRes.data.message || '') && !/pin/i.test(protoAssignRes.data.message || ''),
      `Expected PROTO assign-location response to use 'Bin' label, got: ${protoAssignRes.data.message}`
    );

    const protoInvRackFiltered = await apiCall(
      'GET',
      `/api/team-inventory?rack=${encodeURIComponent('Proto E Rack')}`,
      null,
      tokens.WIP_PROTO
    );
    assert(
      protoInvRackFiltered.status === 200 &&
        Array.isArray(protoInvRackFiltered.data.filters?.availablePins) &&
        protoInvRackFiltered.data.filters.availablePins.includes('BIN-02') &&
        !protoInvRackFiltered.data.filters.availablePins.includes('PR1-P02'),
      'PROTO Rack filter must scope Bin options cleanly'
    );

    // Confirm VIPRA and WARRANTY racks were NOT replaced by PROTO racks
    const vipraLocsRes = await apiCall('GET', '/api/team-locations?team=WIP_VIPRA', null, tokens.WIP_VIPRA);
    assert(
      (vipraLocsRes.data.racks || []).some((r) => r.name === 'VIPRA-RACK-1'),
      'WIP_VIPRA racks must remain untouched by PROTO rack changes'
    );
    const warLocsRes = await apiCall('GET', '/api/team-locations?team=WIP_WARRANTY', null, tokens.WIP_WARRANTY);
    assert(
      (warLocsRes.data.racks || []).some((r) => r.name === 'WARRANTY-BAY-1'),
      'WIP_WARRANTY racks must remain untouched by PROTO rack changes'
    );

    // Empty Pin/Bin creation: WIP_PROTO is blocked (403); ADMIN gets 400 referencing 'Bin'
    const protoRackE = protoLocsRes.data.racks.find((r) => r.name === 'Proto E Rack');
    const wipPinForbidden = await apiCall('POST', `/api/team-locations/racks/${protoRackE._id}/pins`, { code: 'BIN-99' }, tokens.WIP_PROTO);
    assert(wipPinForbidden.status === 403, `Expected 403 for non-ADMIN WIP_PROTO pin creation, got ${wipPinForbidden.status}`);
    const emptyBinRes = await apiCall('POST', `/api/team-locations/racks/${protoRackE._id}/pins`, { code: '' }, tokens.ADMIN);
    assert(
      emptyBinRes.status === 400 && /bin/i.test(emptyBinRes.data.message || '') && !/pin/i.test(emptyBinRes.data.message || ''),
      `Expected ADMIN add-bin error on WIP_PROTO to reference Bin, got: ${emptyBinRes.data.message}`
    );

    // B. Strict WIP Outward Destination Enforcement: ONLY FG_STORE allowed for PROTO, VIPRA, WARRANTY (no FLA, no cross-WIP)
    const protoRejectFla = await apiCall(
      'POST',
      '/api/stock/outward',
      { inventoryRecordId: part4Id, quantity: 2, destination: 'FLA' },
      tokens.WIP_PROTO
    );
    assert(protoRejectFla.status === 400, `Expected 400 for WIP_PROTO -> FLA, got ${protoRejectFla.status}`);

    const protoRejectVipra = await apiCall(
      'POST',
      '/api/stock/outward',
      { inventoryRecordId: part4Id, quantity: 2, destination: 'WIP_VIPRA' },
      tokens.WIP_PROTO
    );
    assert(protoRejectVipra.status === 400, `Expected 400 for WIP_PROTO -> WIP_VIPRA, got ${protoRejectVipra.status}`);

    const protoRejectWar = await apiCall(
      'POST',
      '/api/stock/outward',
      { inventoryRecordId: part4Id, quantity: 2, destination: 'WIP_WARRANTY' },
      tokens.WIP_PROTO
    );
    assert(protoRejectWar.status === 400, `Expected 400 for WIP_PROTO -> WIP_WARRANTY, got ${protoRejectWar.status}`);

    const vipraRejectFla = await apiCall(
      'POST',
      '/api/stock/outward',
      { inventoryRecordId: part4Id, quantity: 2, destination: 'FLA' },
      tokens.WIP_VIPRA
    );
    assert(vipraRejectFla.status === 400, `Expected 400 for WIP_VIPRA -> FLA, got ${vipraRejectFla.status}`);

    const vipraRejectProto = await apiCall(
      'POST',
      '/api/stock/outward',
      { inventoryRecordId: part4Id, quantity: 2, destination: 'WIP_PROTO' },
      tokens.WIP_VIPRA
    );
    assert(vipraRejectProto.status === 400, `Expected 400 for WIP_VIPRA -> WIP_PROTO, got ${vipraRejectProto.status}`);

    const warRejectFla = await apiCall(
      'POST',
      '/api/stock/outward',
      { inventoryRecordId: part4Id, quantity: 1, destination: 'FLA' },
      tokens.WIP_WARRANTY
    );
    assert(warRejectFla.status === 400, `Expected 400 for WIP_WARRANTY -> FLA, got ${warRejectFla.status}`);

    const warRejectVipra = await apiCall(
      'POST',
      '/api/stock/outward',
      { inventoryRecordId: part4Id, quantity: 1, destination: 'WIP_VIPRA' },
      tokens.WIP_WARRANTY
    );
    assert(warRejectVipra.status === 400, `Expected 400 for WIP_WARRANTY -> WIP_VIPRA, got ${warRejectVipra.status}`);

    // WIP_PROTO -> FG_STORE with Supplier Name & Supplier Location + Idempotency (must create ONLY 1 FLA notification!)
    const protoBeforeFgQty = protoPartBalRes.data.items[0].availableQuantity;
    const fgBeforeRes = await apiCall('GET', `/api/team-inventory?team=FG_STORE&q=${encodeURIComponent('PART-4TEAM-PO')}`, null, tokens.ADMIN);
    const fgBeforeQty = fgBeforeRes.data.items?.[0]?.availableQuantity || 0;
    const protoIdempKey = 'idemp-proto-fg-notif-001';
    const protoToFg = await apiCall(
      'POST',
      '/api/stock/outward',
      {
        inventoryRecordId: part4Id,
        quantity: 5,
        destination: 'FG_STORE',
        supplierName: 'Bosch Chassis India',
        supplierLocation: 'Pune, Maharashtra',
        remarks: 'Proto bench transfer to FG Store',
        idempotencyKey: protoIdempKey,
      },
      tokens.WIP_PROTO
    );
    assert(
      protoToFg.status === 200 && protoToFg.data.remainingSourceQuantity === protoBeforeFgQty - 5,
      `WIP_PROTO -> FG_STORE outward failed: status=${protoToFg.status}, expected=${protoBeforeFgQty - 5}, got=${protoToFg.data.remainingSourceQuantity}`
    );
    assert(protoToFg.data.transaction?.destinationTeam === 'FG_STORE', 'Destination team must be FG_STORE');
    assert(protoToFg.data.transaction?.recipient === 'FG Store', `Expected recipient 'FG Store', got ${protoToFg.data.transaction?.recipient}`);

    // Duplicate confirm click with same idempotencyKey must NOT duplicate deduction or FLA notification
    const protoToFgDup = await apiCall(
      'POST',
      '/api/stock/outward',
      {
        inventoryRecordId: part4Id,
        quantity: 5,
        destination: 'FG_STORE',
        supplierName: 'Bosch Chassis India',
        supplierLocation: 'Pune, Maharashtra',
        idempotencyKey: protoIdempKey,
      },
      tokens.WIP_PROTO
    );
    assert(protoToFgDup.status === 200 && protoToFgDup.data.alreadyProcessed === true, 'Duplicate WIP->FG_STORE confirm must return alreadyProcessed: true');

    // Verify FLA received EXACTLY ONE notification for this PROTO -> FG Store outward (with all required details) and mark it read
    const flaNotifsProto = await apiCall('GET', `/api/notifications?q=${encodeURIComponent(protoToFg.data.transaction.transactionId)}&limit=20`, null, tokens.FLA);
    assert(
      flaNotifsProto.status === 200 && flaNotifsProto.data.notifications.length === 1,
      `Expected exactly 1 FLA notification for PROTO->FG_STORE txn, got ${flaNotifsProto.data.notifications?.length}`
    );
    const pNotif = flaNotifsProto.data.notifications[0];
    assert(
      pNotif.title === 'Stock Outward to FG Store' &&
        pNotif.createdByTeam === 'WIP_PROTO' &&
        pNotif.destinationTeam === 'FG_STORE' &&
        pNotif.destinationTeamLabel === 'FG Store' &&
        pNotif.partNumber === 'PART-4TEAM-PO' &&
        pNotif.mpn === 'MPN-4T-01' &&
        pNotif.trackingId === 'TRK-4T-999' &&
        pNotif.program === 'Not Assigned' &&
        pNotif.quantity === 5 &&
        pNotif.supplierName === 'Bosch Chassis India' &&
        pNotif.supplierLocation === 'Pune, Maharashtra' &&
        Boolean(pNotif.transactionDate),
      `FLA FG Store notification missing required details: ${JSON.stringify(pNotif)}`
    );
    const markFlaReadRes = await apiCall('PATCH', `/api/notifications/${pNotif._id}/read`, null, tokens.FLA);
    assert(markFlaReadRes.status === 200 && markFlaReadRes.data.notification?.read === true, 'FLA must be able to mark Stock Outward to FG Store notification as read');

    // Search outward report & transactions by Supplier Name and export CSV containing Supplier headers
    const txnSupplierSearch = await apiCall('GET', `/api/stock/transactions?q=${encodeURIComponent('Bosch Chassis India')}`, null, tokens.WIP_PROTO);
    assert(
      txnSupplierSearch.status === 200 &&
        txnSupplierSearch.data.transactions.some((t) => t.supplierName === 'Bosch Chassis India' && t.supplierLocation === 'Pune, Maharashtra'),
      'Transactions search must return Supplier Name and Supplier Location'
    );
    const reportExportRes = await fetch(
      `${BASE_URL}/api/reports/outward/export?q=${encodeURIComponent('Bosch Chassis India')}`,
      { headers: { Authorization: `Bearer ${tokens.ADMIN}` } }
    );
    const csvText = await reportExportRes.text();
    assert(
      reportExportRes.status === 200 &&
        csvText.includes('Supplier Name') &&
        csvText.includes('Bosch Chassis India') &&
        csvText.includes('Pune, Maharashtra'),
      'Outward CSV export must include Supplier Name & Supplier Location'
    );

    // FG_STORE balance verification & WIP isolation check
    const fgBalRes = await apiCall('GET', `/api/team-inventory?team=FG_STORE&q=${encodeURIComponent('PART-4TEAM-PO')}`, null, tokens.ADMIN);
    assert(
      fgBalRes.status === 200 && fgBalRes.data.items?.[0]?.availableQuantity === fgBeforeQty + 5,
      `Expected FG_STORE combined balance ${fgBeforeQty + 5}, got ${fgBalRes.data.items?.[0]?.availableQuantity}`
    );
    const protoBlockedFg = await apiCall('GET', '/api/team-inventory?team=FG_STORE', null, tokens.WIP_PROTO);
    assert(
      protoBlockedFg.status === 200 &&
        protoBlockedFg.data.owningTeam === 'WIP_PROTO' &&
        (protoBlockedFg.data.items || []).every((b) => b.owningTeam === 'WIP_PROTO'),
      `WIP_PROTO team=FG_STORE must stay strictly locked to WIP_PROTO, got owningTeam=${protoBlockedFg.data.owningTeam}`
    );

    // Availability endpoint returns current FLA stock without mutating balances
    const flaSnapRes = await apiCall('GET', `/api/stock/outward/items?q=${encodeURIComponent('TRK-4T-999')}`, null, tokens.FLA);
    const expectedFlaAvail = flaSnapRes.data.items?.[0]?.availableQuantity;
    const availCheckRes = await apiCall('GET', `/api/availability?q=${encodeURIComponent('PART-4TEAM-PO')}`, null, tokens.WIP_PROTO);
    const availCheckRes2 = await apiCall('GET', `/api/availability?q=${encodeURIComponent('PART-4TEAM-PO')}`, null, tokens.WIP_PROTO);
    assert(
      availCheckRes.status === 200 &&
        availCheckRes.data.items?.[0]?.availableQuantity === expectedFlaAvail &&
        availCheckRes2.data.items?.[0]?.availableQuantity === expectedFlaAvail,
      `Availability check must report FLA stock (${expectedFlaAvail}) without mutating balances, got: ${JSON.stringify(availCheckRes.data)}`
    );

    console.log('[PASS] 18. PROTO 6 racks & Bin labels, FG_STORE destination rules, Supplier fields, and Availability read-only check verified.');

    // -------------------------------------------------------------------------
    // 19. Admin-Only Rack Customization & Strict Team Isolation
    // -------------------------------------------------------------------------
    const existingProtoRack = protoLocsRes.data.racks[0];
    // 19a. All non-ADMIN roles must get 403 on write operations & cross-team reads
    for (const nonAdminRole of ['FLA', 'WIP_PROTO', 'WIP_VIPRA', 'WIP_WARRANTY']) {
      const forbidCreate = await apiCall(
        'POST',
        '/api/team-locations/racks',
        { team: nonAdminRole, name: `Blocked-${nonAdminRole}`, active: true },
        tokens[nonAdminRole]
      );
      assert(forbidCreate.status === 403, `Expected 403 creating rack as ${nonAdminRole}, got ${forbidCreate.status}`);

      const forbidPatch = await apiCall(
        'PATCH',
        `/api/team-locations/racks/${existingProtoRack._id}`,
        { name: 'Tampered' },
        tokens[nonAdminRole]
      );
      assert(forbidPatch.status === 403, `Expected 403 patching rack as ${nonAdminRole}, got ${forbidPatch.status}`);

      const forbidDelete = await apiCall(
        'DELETE',
        `/api/team-locations/racks/${existingProtoRack._id}`,
        null,
        tokens[nonAdminRole]
      );
      assert(forbidDelete.status === 403, `Expected 403 deleting rack as ${nonAdminRole}, got ${forbidDelete.status}`);

      const crossTeamTarget = nonAdminRole === 'FLA' ? 'WIP_PROTO' : 'FLA';
      const forbidCrossRead = await apiCall(
        'GET',
        `/api/team-locations?team=${crossTeamTarget}`,
        null,
        tokens[nonAdminRole]
      );
      assert(forbidCrossRead.status === 403, `Expected 403 cross-team rack read as ${nonAdminRole} -> ${crossTeamTarget}, got ${forbidCrossRead.status}`);
    }

    // 19b. ADMIN creates active team-specific racks across FLA, PROTO, VIPRA, WARRANTY + an inactive FLA rack
    const flaNewRackRes = await apiCall(
      'POST',
      '/api/team-locations/racks',
      { team: 'FLA', name: 'Rack N', active: true, pins: ['BIN-N1', 'BIN-N2'] },
      tokens.ADMIN
    );
    assert(flaNewRackRes.status === 201 && flaNewRackRes.data.rack?.name === 'Rack N', 'ADMIN must create active FLA Rack N');

    const flaInactiveRackRes = await apiCall(
      'POST',
      '/api/team-locations/racks',
      { team: 'FLA', name: 'Rack Inactive-Z', active: false, pins: ['BIN-Z1'] },
      tokens.ADMIN
    );
    assert(flaInactiveRackRes.status === 201 && flaInactiveRackRes.data.rack?.active === false, 'ADMIN must create inactive FLA rack');

    const protoNewRackRes = await apiCall(
      'POST',
      '/api/team-locations/racks',
      { team: 'WIP_PROTO', name: 'Proto K Rack', active: true, pins: ['BIN-K1'] },
      tokens.ADMIN
    );
    assert(protoNewRackRes.status === 201 && protoNewRackRes.data.rack?.name === 'Proto K Rack', 'ADMIN must create PROTO rack');

    const vipraNewRackRes = await apiCall(
      'POST',
      '/api/team-locations/racks',
      { team: 'WIP_VIPRA', name: 'VIPRA-RACK-9', active: true, pins: ['V9-P01'] },
      tokens.ADMIN
    );
    assert(vipraNewRackRes.status === 201, 'ADMIN must create VIPRA rack');

    const warNewRackRes = await apiCall(
      'POST',
      '/api/team-locations/racks',
      { team: 'WIP_WARRANTY', name: 'WARRANTY-RACK-9', active: true, pins: ['W9-P01'] },
      tokens.ADMIN
    );
    assert(warNewRackRes.status === 201, 'ADMIN must create WARRANTY rack');

    // Verify each team sees ONLY its own active racks
    const flaView = await apiCall('GET', '/api/team-locations?team=FLA&includeInactive=true', null, tokens.FLA);
    assert(flaView.status === 200 && flaView.data.canEdit === false, 'FLA GET team-locations must return canEdit=false');
    const flaNames = (flaView.data.racks || []).map((r) => r.name);
    assert(flaNames.includes('Rack N') && !flaNames.includes('Rack Inactive-Z') && !flaNames.includes('Proto K Rack') && !flaNames.includes('VIPRA-RACK-9') && !flaNames.includes('WARRANTY-RACK-9'), `FLA rack isolation failed: ${flaNames.join(', ')}`);

    const protoView = await apiCall('GET', '/api/team-locations?team=WIP_PROTO', null, tokens.WIP_PROTO);
    const protoNames = (protoView.data.racks || []).map((r) => r.name);
    assert(protoNames.includes('Proto K Rack') && !protoNames.includes('Rack N') && !protoNames.includes('VIPRA-RACK-9') && !protoNames.includes('WARRANTY-RACK-9'), `PROTO rack isolation failed: ${protoNames.join(', ')}`);

    const vipraView = await apiCall('GET', '/api/team-locations?team=WIP_VIPRA', null, tokens.WIP_VIPRA);
    const vipraNames = (vipraView.data.racks || []).map((r) => r.name);
    assert(vipraNames.includes('VIPRA-RACK-9') && !vipraNames.includes('Rack N') && !vipraNames.includes('Proto K Rack') && !vipraNames.includes('WARRANTY-RACK-9'), `VIPRA rack isolation failed: ${vipraNames.join(', ')}`);

    const warView = await apiCall('GET', '/api/team-locations?team=WIP_WARRANTY', null, tokens.WIP_WARRANTY);
    const warNames = (warView.data.racks || []).map((r) => r.name);
    assert(warNames.includes('WARRANTY-RACK-9') && !warNames.includes('Rack N') && !warNames.includes('Proto K Rack') && !warNames.includes('VIPRA-RACK-9'), `WARRANTY rack isolation failed: ${warNames.join(', ')}`);

    // Verify new active racks appear immediately in inventory filter dropdowns ONLY for the owning team
    const flaInvFiltersRes = await apiCall('GET', '/api/inventory?limit=5', null, tokens.FLA);
    assert(
      flaInvFiltersRes.status === 200 &&
        flaInvFiltersRes.data.filters.availableRacks.includes('RACK N') &&
        !flaInvFiltersRes.data.filters.availableRacks.includes('RACK INACTIVE-Z') &&
        !flaInvFiltersRes.data.filters.availableRacks.includes('PROTO K RACK'),
      `FLA inventory availableRacks mismatch: ${JSON.stringify(flaInvFiltersRes.data.filters?.availableRacks)}`
    );
    for (const [roleKey, expectedRack] of [
      ['WIP_PROTO', 'Proto K Rack'],
      ['WIP_VIPRA', 'VIPRA-RACK-9'],
      ['WIP_WARRANTY', 'WARRANTY-RACK-9'],
    ]) {
      const teamInvRes = await apiCall('GET', '/api/team-inventory?limit=5', null, tokens[roleKey]);
      const rList = teamInvRes.data.filters?.availableRacks || [];
      assert(
        teamInvRes.status === 200 && rList.includes(expectedRack) && !rList.includes('Rack N'),
        `${roleKey} team-inventory availableRacks mismatch: ${JSON.stringify(rList)}`
      );
    }

    // FLA can inward into active Admin-created Rack N, but NOT into Inactive Rack Inactive-Z
    const inwardInactiveReject = await apiCall(
      'POST',
      '/api/inventory',
      {
        partNumber: 'PART-INACTIVE-RACK',
        mpn: 'MPN-IR-1',
        destination: 'WIP PROTO',
        quantity: 5,
        minStockThreshold: 2,
        rack: 'Rack Inactive-Z',
        bin: 'BIN-Z1',
      },
      tokens.FLA
    );
    assert(inwardInactiveReject.status === 400, `Expected 400 for inactive FLA rack, got ${inwardInactiveReject.status}`);

    const inwardCustomRes = await apiCall(
      'POST',
      '/api/inventory',
      {
        partNumber: 'PART-RACK-N-01',
        mpn: 'MPN-RN-01',
        destination: 'WIP PROTO',
        quantity: 12,
        minStockThreshold: 3,
        rack: 'Rack N',
        bin: 'BIN-N1',
      },
      tokens.FLA
    );
    assert(inwardCustomRes.status === 201 && inwardCustomRes.data.item?.rack === 'RACK N', 'FLA Inward succeeded using Admin-created active Rack N');

    // Occupied rack deletion must be blocked (400), while deactivation succeeds and keeps stock intact
    const delOccupiedRes = await apiCall('DELETE', `/api/team-locations/racks/${flaNewRackRes.data.rack._id}`, null, tokens.ADMIN);
    assert(delOccupiedRes.status === 400, `Expected 400 deleting occupied FLA Rack N, got ${delOccupiedRes.status}`);

    const deactivateOccupiedRes = await apiCall(
      'PATCH',
      `/api/team-locations/racks/${flaNewRackRes.data.rack._id}`,
      { active: false },
      tokens.ADMIN
    );
    assert(deactivateOccupiedRes.status === 200 && deactivateOccupiedRes.data.rack?.active === false, 'ADMIN deactivation of occupied rack must succeed while preserving stock');

    const partAfterDeact = await apiCall('GET', `/api/inventory/${inwardCustomRes.data.item._id}`, null, tokens.FLA);
    assert(partAfterDeact.status === 200 && partAfterDeact.data.item?.rack === 'RACK N' && partAfterDeact.data.item?.availableQuantity === 12, 'Deactivating rack must preserve existing part assignment & quantity');

    // Deleting an empty rack as ADMIN succeeds
    const delEmptyRes = await apiCall('DELETE', `/api/team-locations/racks/${flaInactiveRackRes.data.rack._id}`, null, tokens.ADMIN);
    assert(delEmptyRes.status === 200 && delEmptyRes.data.success, 'ADMIN deleting empty rack must succeed');

    console.log('[PASS] 19. Admin-only Rack Customization, active/inactive status, occupied delete protection, and strict team isolation verified.');

    // -------------------------------------------------------------------------
    // 20. Duplicate Part Detection, Additional Quantity History & Protected Delete
    // -------------------------------------------------------------------------
    // Reactivate Rack A/B or use active Rack A for clean inward creation
    const aggCreateRes = await apiCall(
      'POST',
      '/api/inventory',
      {
        partNumber: 'PART-AGG-50',
        mpn: 'MPN-AGG-50',
        supplierName: 'Bosch Original',
        supplierDetails: 'Nashik Plant Batch-1',
        destination: 'WIP PROTO',
        program: 'Skoda',
        quantity: 50,
        minStockThreshold: 10,
        rack: 'Rack A',
        bin: 'BIN-01',
        remarks: 'First registration batch',
      },
      tokens.FLA
    );
    assert(aggCreateRes.status === 201 && aggCreateRes.data.item?.availableQuantity === 50, 'Failed creating PART-AGG-50 (qty 50)');
    const aggPartId = aggCreateRes.data.item._id;
    const aggOrigCreatedAt = aggCreateRes.data.item.createdAt;

    // Different MPN / Program / distinct Tracking ID sharing Part Number must NOT combine
    const diffMpnRes = await apiCall(
      'POST',
      '/api/inventory',
      {
        partNumber: 'PART-AGG-50',
        mpn: 'MPN-AGG-DIFFERENT',
        destination: 'WIP PROTO',
        program: 'Skoda',
        quantity: 10,
        minStockThreshold: 2,
        rack: 'Rack B',
        bin: 'BIN-01',
      },
      tokens.FLA
    );
    assert(diffMpnRes.status === 201, `Distinct MPN sharing Part Number must create separate component, got ${diffMpnRes.status}`);

    // Submitting identical identity (PART-AGG-50 + MPN-AGG-50 + Skoda) MUST create a completely separate record with unique barcode
    const dupDetectRes = await apiCall(
      'POST',
      '/api/inventory',
      {
        partNumber: 'PART-AGG-50',
        mpn: 'MPN-AGG-50',
        supplierName: 'Bosch Repeat',
        destination: 'WIP PROTO',
        program: 'Skoda',
        quantity: 30,
        minStockThreshold: 10,
        rack: 'Rack A',
        bin: 'BIN-01',
      },
      tokens.FLA
    );
    assert(
      dupDetectRes.status === 201 &&
        dupDetectRes.data.item?.partNumber === 'PART-AGG-50' &&
        String(dupDetectRes.data.item?._id) !== String(aggPartId) &&
        Boolean(dupDetectRes.data.item?.barcode) &&
        dupDetectRes.data.item.barcode !== aggCreateRes.data.item.barcode,
      `Expected 201 separate record with new unique barcode, got ${dupDetectRes.status}: ${JSON.stringify(dupDetectRes.data)}`
    );

    // FLA Inward table displays 2 separate rows matching MPN-AGG-50 with independent quantities & barcodes (50 and 30)
    const separateListRes = await apiCall('GET', `/api/inventory?q=${encodeURIComponent('MPN-AGG-50')}`, null, tokens.FLA);
    assert(
      separateListRes.data.items.length === 2 &&
        separateListRes.data.items.reduce((s, r) => s + r.availableQuantity, 0) === 80,
      'Duplicate Part Number must create 2 separate records in FLA inventory without overwriting or merging'
    );

    // Availability Checker must aggregate all active PART-AGG-50 records into 1 combined row (50 + 10 + 30 = 90)
    const availAggRes = await apiCall('GET', '/api/availability?q=PART-AGG-50', null, tokens.WIP_PROTO);
    assert(
      availAggRes.status === 200 &&
        availAggRes.data.items.length === 1 &&
        availAggRes.data.items[0].partNumber === 'PART-AGG-50' &&
        availAggRes.data.items[0].availableQuantity === 90 &&
        availAggRes.data.items[0].recordCount === 3,
      `Availability Checker expected 1 combined row (90 units across 3 lots), got ${JSON.stringify(availAggRes.data)}`
    );

    // WIP PROTO bulk/single request spanning multiple lots (65 units when max single lot is 50)
    const multiLotReqRes = await apiCall(
      'POST',
      '/api/requests',
      {
        inventoryRecordId: availAggRes.data.items[0]._id,
        requestedQuantity: 65,
        requiredDate: new Date(Date.now() + 86400000).toISOString().split('T')[0],
        purpose: 'Combined availability multi-lot issue verification',
      },
      tokens.WIP_PROTO
    );
    assert(multiLotReqRes.status === 201, `Multi-lot request failed: ${JSON.stringify(multiLotReqRes.data)}`);
    const multiReqId = multiLotReqRes.data.request._id;
    const multiAccRes = await apiCall('PATCH', `/api/requests/${multiReqId}/accept`, { acceptedQuantity: 65 }, tokens.FLA);
    assert(multiAccRes.status === 200, 'FLA accept multi-lot request failed');
    const multiIssRes = await apiCall('POST', `/api/requests/${multiReqId}/issue`, { issueQuantity: 65 }, tokens.FLA);
    assert(multiIssRes.status === 200 && multiIssRes.data.request?.status === 'ISSUED', `Multi-lot issue failed: ${JSON.stringify(multiIssRes.data)}`);

    const availAfterMulti = await apiCall('GET', '/api/availability?q=PART-AGG-50', null, tokens.WIP_PROTO);
    assert(
      availAfterMulti.status === 200 &&
        availAfterMulti.data.items.length === 1 &&
        availAfterMulti.data.items[0].availableQuantity === 25 &&
        availAfterMulti.data.items[0].myTeamStock === 65,
      `Post multi-lot issue expected FLA=25 and PROTO=65, got ${JSON.stringify(availAfterMulti.data.items)}`
    );

    // WIP PROTO cannot outward to FLA or WIP_VIPRA (must strictly go to FG_STORE)
    const protoToFlaBlocked = await apiCall(
      'POST',
      '/api/stock/outward',
      { inventoryRecordId: aggPartId, quantity: 2, destination: 'FLA', remarks: 'Invalid dest test' },
      tokens.WIP_PROTO
    );
    assert(protoToFlaBlocked.status === 400, `Expected 400 for WIP_PROTO -> FLA, got ${protoToFlaBlocked.status}`);
    const protoToFgAgg = await apiCall(
      'POST',
      '/api/stock/outward',
      { inventoryRecordId: aggPartId, quantity: 3, destination: 'FG_STORE', remarks: 'Prototype dispatch remarks' },
      tokens.WIP_PROTO
    );
    assert(protoToFgAgg.status === 200 && protoToFgAgg.data.destinationTeam === 'FG_STORE', `WIP_PROTO -> FG_STORE failed: ${JSON.stringify(protoToFgAgg.data)}`);
    const flaFgNotifs = await apiCall('GET', '/api/notifications?q=PART-AGG-50', null, tokens.FLA);
    const matchingFgNotif = (flaFgNotifs.data.notifications || []).find(
      (n) => n.type === 'WIP_FG_STORE_OUTWARD' && n.transactionId === protoToFgAgg.data.transaction?.transactionId
    );
    assert(
      Boolean(matchingFgNotif) &&
        matchingFgNotif.createdByTeam === 'WIP_PROTO' &&
        matchingFgNotif.destinationTeamLabel === 'FG Store' &&
        matchingFgNotif.quantity === 3 &&
        matchingFgNotif.remarks === 'Prototype dispatch remarks',
      `FLA FG Store notification missing expected details: ${JSON.stringify(matchingFgNotif)}`
    );

    // Refresh aggPart's current stock before testing direct /api/stock/inward additions
    const aggCurRes = await apiCall('GET', `/api/inventory/${aggPartId}`, null, tokens.FLA);
    const aggPreQty = aggCurRes.data.item?.availableQuantity ?? 0;

    // Confirm Additional Inward (+30) via /api/stock/inward with idempotency protection
    await new Promise((r) => setTimeout(r, 20));
    const addInwIdemp = 'demo-inw-idemp-agg-30';
    const addQtyRes = await apiCall(
      'POST',
      '/api/stock/inward',
      {
        inventoryRecordId: aggPartId,
        quantity: 30,
        supplierName: 'Continental India',
        supplierDetails: 'Bengaluru Lot #2',
        rack: 'Rack A',
        bin: 'BIN-01',
        remarks: 'Second inward lot',
        idempotencyKey: addInwIdemp,
      },
      tokens.FLA
    );
    assert(addQtyRes.status === 201 && addQtyRes.data.item?.availableQuantity === aggPreQty + 30, `Additional inward expected total ${aggPreQty + 30}, got ${addQtyRes.data.item?.availableQuantity}`);
    assert(
      addQtyRes.data.transaction?.previousQuantity === aggPreQty &&
        addQtyRes.data.transaction?.quantity === 30 &&
        addQtyRes.data.transaction?.newQuantity === aggPreQty + 30 &&
        addQtyRes.data.transaction?.supplierName === 'Continental India' &&
        addQtyRes.data.transaction?.supplierDetails === 'Bengaluru Lot #2',
      `Additional inward transaction missing history snapshots: ${JSON.stringify(addQtyRes.data.transaction)}`
    );

    // Live case-insensitive Part Number duplicate check (/api/inventory/check-part)
    const liveMissRes = await apiCall('GET', '/api/inventory/check-part?partNumber=NO-SUCH-PART-XYZ', null, tokens.FLA);
    assert(liveMissRes.status === 200 && liveMissRes.data.exists === false, 'check-part must return exists=false for unknown part');
    const liveHitRes = await apiCall('GET', '/api/inventory/check-part?partNumber=part-agg-50', null, tokens.FLA);
    assert(
      liveHitRes.status === 200 &&
        liveHitRes.data.exists === true &&
        liveHitRes.data.item?.partNumber === 'PART-AGG-50',
      `check-part must detect normalized PART-AGG-50 case-insensitively, got ${JSON.stringify(liveHitRes.data)}`
    );

    // Re-submit with same idempotencyKey -> must NOT double add
    const addQtyDupRes = await apiCall(
      'POST',
      '/api/stock/inward',
      {
        inventoryRecordId: aggPartId,
        quantity: 30,
        supplierName: 'Continental India',
        idempotencyKey: addInwIdemp,
      },
      tokens.FLA
    );
    assert(
      addQtyDupRes.status === 200 &&
        addQtyDupRes.data.alreadyProcessed === true &&
        addQtyDupRes.data.item?.availableQuantity === aggPreQty + 30,
      'Duplicate confirm with same idempotencyKey must not double-add stock'
    );

    // Perform a second independent Additional Inward (+20) with distinct supplier & location
    await new Promise((r) => setTimeout(r, 20));
    const addQty2Res = await apiCall(
      'POST',
      '/api/stock/inward',
      {
        inventoryRecordId: aggPartId,
        quantity: 20,
        supplierName: 'Marelli Supplier C',
        supplierLocation: 'Chennai Hub',
        poNumber: 'PO-ADD-202',
        rack: 'Rack A',
        bin: 'BIN-01',
        remarks: 'Third inward batch',
        idempotencyKey: 'demo-inw-idemp-agg-20',
      },
      tokens.FLA
    );
    assert(addQty2Res.status === 201 && addQty2Res.data.item?.availableQuantity === aggPreQty + 50, `Second additional inward expected total ${aggPreQty + 50}, got ${addQty2Res.data.item?.availableQuantity}`);

    // Verify View Content details show 3 separate chronological inwardHistory entries (50, 30, 20) & original createdAt preserved
    const aggDetailsRes = await apiCall('GET', `/api/inventory/${aggPartId}`, null, tokens.FLA);
    assert(
      aggDetailsRes.status === 200 &&
        String(aggDetailsRes.data.item.createdAt) === String(aggOrigCreatedAt) &&
        Array.isArray(aggDetailsRes.data.inwardHistory) &&
        aggDetailsRes.data.inwardHistory.length === 3 &&
        aggDetailsRes.data.inwardHistory[0].quantity === 50 &&
        aggDetailsRes.data.inwardHistory[0].supplierName === 'Bosch Original' &&
        aggDetailsRes.data.inwardHistory[1].quantity === 30 &&
        aggDetailsRes.data.inwardHistory[1].supplierName === 'Continental India' &&
        aggDetailsRes.data.inwardHistory[2].quantity === 20 &&
        aggDetailsRes.data.inwardHistory[2].supplierName === 'Marelli Supplier C' &&
        aggDetailsRes.data.inwardHistory[2].supplierLocation === 'Chennai Hub',
      `Expected 3 chronological inwardHistory entries (50, 30, 20), got ${JSON.stringify(aggDetailsRes.data.inwardHistory)}`
    );

    // Verify newest-first sorting places PART-AGG-50 at top of inventory list
    const newestTopRes = await apiCall('GET', '/api/inventory?limit=5&page=1', null, tokens.FLA);
    assert(String(newestTopRes.data.items[0]._id) === String(aggPartId), `Expected PART-AGG-50 at top after re-inward, got ${newestTopRes.data.items[0]?.partNumber}`);

    // Delete protections: WIP roles get 403; ADMIN and FLA get 400 (cannot delete with stock/history -> deactivate instead)
    for (const wipRole of ['WIP_PROTO', 'WIP_VIPRA', 'WIP_WARRANTY']) {
      const wipDelForbidden = await apiCall('DELETE', `/api/inventory/${aggPartId}`, null, tokens[wipRole]);
      assert(wipDelForbidden.status === 403, `Expected 403 DELETE as ${wipRole}, got ${wipDelForbidden.status}`);
    }

    const flaDelUnsafe = await apiCall('DELETE', `/api/inventory/${aggPartId}`, null, tokens.FLA);
    assert(
      flaDelUnsafe.status === 400 && flaDelUnsafe.data.canDeactivateInstead === true,
      `Expected 400 DELETE protection with canDeactivateInstead for FLA, got ${flaDelUnsafe.status}: ${JSON.stringify(flaDelUnsafe.data)}`
    );

    const adminDelUnsafe = await apiCall('DELETE', `/api/inventory/${aggPartId}`, null, tokens.ADMIN);
    assert(
      adminDelUnsafe.status === 400 && adminDelUnsafe.data.canDeactivateInstead === true,
      `Expected 400 DELETE protection with canDeactivateInstead, got ${adminDelUnsafe.status}: ${JSON.stringify(adminDelUnsafe.data)}`
    );

    // ADMIN / FLA deactivates safely (history retained)
    const adminDeactRes = await apiCall('PATCH', `/api/inventory/${aggPartId}/deactivate`, null, tokens.FLA);
    assert(adminDeactRes.status === 200 && adminDeactRes.data.item?.active === false, 'FLA deactivate must succeed');
    const histAfterDeact = await apiCall('GET', `/api/stock/transactions?q=${encodeURIComponent('PART-AGG-50')}`, null, tokens.FLA);
    assert(histAfterDeact.status === 200 && histAfterDeact.data.transactions.length >= 2, 'Audit history must remain intact after deactivation');

    // Clean unused component (0 stock, 0 transactions) CAN be deleted permanently by FLA (and ADMIN)
    const emptyUnusedRes = await apiCall(
      'POST',
      '/api/inventory',
      {
        partNumber: 'PART-EMPTY-DEL',
        mpn: 'MPN-EMPTY-DEL',
        destination: 'WIP PROTO',
        quantity: 0,
        minStockThreshold: 1,
        rack: 'Rack A',
        bin: 'BIN-01',
      },
      tokens.FLA
    );
    assert(emptyUnusedRes.status === 201, 'Created 0-qty clean part for delete test');
    const badCaseDelRes = await apiCall(
      'DELETE',
      `/api/inventory/${emptyUnusedRes.data.item._id}`,
      { confirmPartNumber: 'part-empty-del' },
      tokens.FLA
    );
    assert(
      badCaseDelRes.status === 400 && badCaseDelRes.data.code === 'PART_NUMBER_CONFIRMATION_MISMATCH',
      `Expected 400 PART_NUMBER_CONFIRMATION_MISMATCH for wrong case, got ${badCaseDelRes.status}`
    );
    const cleanDelRes = await apiCall(
      'DELETE',
      `/api/inventory/${emptyUnusedRes.data.item._id}`,
      { confirmPartNumber: 'PART-EMPTY-DEL' },
      tokens.FLA
    );
    assert(cleanDelRes.status === 200 && cleanDelRes.data.success, `Expected 200 deleting 0-stock 0-history component as FLA with exact Part Number match, got ${cleanDelRes.status}`);

    console.log('[PASS] 20. Duplicate part detection, Request Additional Quantity atomic inward history, and protected Delete/Deactivate verified.');

    console.log('\nALL DEMO MODE VERIFICATION CHECKS PASSED (20/20 Groups, All 5 Roles).');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
};

runSuite()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\nVERIFICATION FAILED:', err);
    process.exit(1);
  });
