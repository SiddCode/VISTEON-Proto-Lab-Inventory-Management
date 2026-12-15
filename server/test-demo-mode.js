/**
 * Comprehensive Automated Verification Suite for VISTEON DEMO Mode (Ephemeral In-Memory Mode)
 *
 * Sets DEMO_MODE=true BEFORE loading `src/server.js` (bypassing MongoDB cleanly),
 * exercising all 5 fixed roles (ADMIN, FLA, WIP_PROTO, WIP_VIPRA, WIP_WARRANTY) and all 12 safeguards.
 */
process.env.DEMO_MODE = 'true';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_runner_ephemeral_jwt_secret_for_demo_suite_verification_2026';
process.env.MONGO_URI = 'mongodb://127.0.0.1:1/must_never_connect_in_demo_mode';

// Inject test-only demo passwords cleanly via environment variables (zero fallback defaults in app code)
process.env.DEMO_ADMIN_PASSWORD = process.env.DEMO_ADMIN_PASSWORD || 'TestAdminPass#901';
process.env.DEMO_FLA_PASSWORD = process.env.DEMO_FLA_PASSWORD || 'TestFlaPass#902';
process.env.DEMO_PROTO_PASSWORD = process.env.DEMO_PROTO_PASSWORD || 'TestProtoPass#903';
process.env.DEMO_VIPRA_PASSWORD = process.env.DEMO_VIPRA_PASSWORD || 'TestVipraPass#904';
process.env.DEMO_WARRANTY_PASSWORD = process.env.DEMO_WARRANTY_PASSWORD || 'TestWarrantyPass#905';

const { spawnSync } = require('child_process');
const path = require('path');
const mongoose = require('mongoose');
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
    assert(mongoose.connection.readyState === 0, 'Mongoose connection must remain disconnected (0) in DEMO_MODE=true');
    const healthRes = await apiCall('GET', '/api/health');
    const health = healthRes.data;
    assert(healthRes.status === 200, `Health HTTP status expected 200, got ${healthRes.status}`);
    assert(health.status === 'healthy', 'Health must be healthy');
    assert(health.mode === 'DEMO', 'Mode must be DEMO');
    assert(health.ephemeral === true, 'Ephemeral must be true');
    assert(health.database?.readyState === 0, 'MongoDB readyState must remain 0');
    console.log('[PASS] 1. Express app loaded in DEMO_MODE=true with zero MongoDB connection.');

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
      assert(acc.email.endsWith('@visteon-demo.local'), `Expected dedicated temporary demo email, got ${acc.email}`);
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
      { partNumber: 'DEMO-BAD-RACK', mpn: 'M99', trackingId: 'T-BAD', program: 'Skoda', quantity: 20, rack: 'Rack Z', bin: 'B1' },
      tokens.FLA
    );
    assert(badRackRes.status === 400, 'Invalid rack outside Rack A..D must return 400');

    const goodPartRes = await apiCall(
      'POST',
      '/api/inventory',
      {
        partNumber: 'DEMO-E2E-PART',
        mpn: 'MPN-E2E-001',
        trackingId: 'TRK-E2E-001',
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
      { role: 'WIP_PROTO', qty: 40, rack: 'PROTO-RACK-1', pin: 'PR1-P02' },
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

    console.log('\nALL DEMO MODE VERIFICATION CHECKS PASSED (10/10 Groups, All 5 Roles).');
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
