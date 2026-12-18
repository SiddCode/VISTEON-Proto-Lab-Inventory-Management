/**
 * VISTEON JWT Authentication Standardisation Verification Suite
 * Tests both DEMO_MODE=true (--mode=demo) and MongoDB mode (--mode=mongo)
 * without mutating any persistent database records.
 *
 * Verifies:
 * 1. All 5 roles (ADMIN, FLA, WIP_PROTO, WIP_VIPRA, WIP_WARRANTY) receive standardised JWT claims:
 *    iss, aud, sub, iat, exp, jti, role, team (and demo:true in DEMO mode), with custom `id` removed.
 * 2. Correct issuer and audience accepted on protected routes.
 * 3. Wrong issuer rejected with HTTP 401.
 * 4. Wrong audience rejected with HTTP 401.
 * 5. Expired token rejected with HTTP 401.
 * 6. Invalid signature rejected with HTTP 401.
 * 7. Missing subject (sub) rejected with HTTP 401.
 * 8. Legacy custom `{ id }` token without required standard claims rejected with HTTP 401.
 * 9. Disallowed algorithm (`HS512` / `none`) rejected with HTTP 401.
 * 10. Mismatched role/team claims and cross-team access enforced strictly on backend (401/403).
 * 11. Login, /api/auth/me, and protected routes work end-to-end across all 5 roles.
 */

const crypto = require('crypto');
const path = require('path');
const { spawnSync } = require('child_process');
const jwt = require('jsonwebtoken');

const modeArg = process.argv.find((a) => a.startsWith('--mode='));
const MODE = modeArg ? modeArg.split('=')[1].toLowerCase() : 'demo';

if (MODE === 'demo') {
  process.env.DEMO_MODE = 'true';
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_runner_ephemeral_jwt_secret_for_jwt_std_suite_2026';
  process.env.MONGO_URI = 'mongodb://127.0.0.1:1/must_never_connect_in_demo_mode';
  process.env.DEMO_ADMIN_PASSWORD = process.env.DEMO_ADMIN_PASSWORD || 'TestAdminPass#901';
  process.env.DEMO_FLA_PASSWORD = process.env.DEMO_FLA_PASSWORD || 'TestFlaPass#902';
  process.env.DEMO_PROTO_PASSWORD = process.env.DEMO_PROTO_PASSWORD || 'TestProtoPass#903';
  process.env.DEMO_VIPRA_PASSWORD = process.env.DEMO_VIPRA_PASSWORD || 'TestVipraPass#904';
  process.env.DEMO_WARRANTY_PASSWORD = process.env.DEMO_WARRANTY_PASSWORD || 'TestWarrantyPass#905';
} else {
  require('dotenv').config({ path: path.join(__dirname, '.env') });
}

const {
  getJwtConfig,
  DEFAULT_JWT_ISSUER,
  DEFAULT_JWT_AUDIENCE,
  DEFAULT_JWT_ALGORITHM,
} = require('./src/config/jwtConfig');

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

const runSuite = async () => {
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
    console.log(`\n=== VISTEON JWT STANDARDISATION VERIFICATION (${MODE.toUpperCase()} MODE) ===`);

    const cfg = getJwtConfig({ demo: MODE === 'demo' });
    assert(cfg.issuer === (process.env.JWT_ISSUER || DEFAULT_JWT_ISSUER), `Central issuer resolved (${cfg.issuer})`);
    assert(cfg.audience === (process.env.JWT_AUDIENCE || DEFAULT_JWT_AUDIENCE), `Central audience resolved (${cfg.audience})`);
    assert(cfg.algorithm === DEFAULT_JWT_ALGORITHM, `Central algorithm enforced (${cfg.algorithm})`);

    const credentials =
      MODE === 'demo'
        ? require('./src/demo/demoStore').getValidatedDemoCredentials()
        : [
            { role: 'ADMIN', team: 'ADMIN', email: 'admin@visteon.com', password: process.env.TEST_ADMIN_PASSWORD || 'admin123' },
            { role: 'FLA', team: 'FLA', email: 'fla@visteon.com', password: process.env.TEST_FLA_PASSWORD || 'fla@2026' },
            { role: 'WIP_PROTO', team: 'WIP PROTO', email: 'wip.proto@visteon.com', password: process.env.TEST_WIP_PROTO_PASSWORD || 'wip_proto@2026' },
            { role: 'WIP_VIPRA', team: 'WIP VIPRA', email: 'wip.vipra@visteon.com', password: process.env.TEST_WIP_VIPRA_PASSWORD || 'wip_vipra@2026' },
            { role: 'WIP_WARRANTY', team: 'WIP WARRANTY', email: 'wip.warranty@visteon.com', password: process.env.TEST_WIP_WARRANTY_PASSWORD || 'wip_warranty@2026' },
          ];

    const sessions = {};
    const jtis = new Set();

    // 1. Login all 5 roles & validate all required standard JWT claims
    for (const c of credentials) {
      const loginRes = await apiCall('POST', '/api/auth/login', {
        email: c.email,
        password: c.password,
      });
      assert(loginRes.status === 200 && loginRes.data.token, `Login succeeded for ${c.role}`);

      const verified = jwt.verify(loginRes.data.token, cfg.secret, {
        algorithms: [cfg.algorithm],
        issuer: cfg.issuer,
        audience: cfg.audience,
      });

      const header = JSON.parse(Buffer.from(loginRes.data.token.split('.')[0], 'base64url').toString('utf8'));
      assert(header.alg === 'HS256', `${c.role} JWT header uses HS256`);
      assert(verified.iss === cfg.issuer, `${c.role} JWT has correct iss`);
      assert(verified.aud === cfg.audience, `${c.role} JWT has correct aud`);
      assert(verified.sub === String(loginRes.data.user.id), `${c.role} JWT sub matches user id`);
      assert(!('id' in verified), `${c.role} JWT omits legacy custom id claim`);
      assert(typeof verified.iat === 'number' && typeof verified.exp === 'number' && verified.exp > verified.iat, `${c.role} JWT has valid iat/exp`);
      assert(typeof verified.jti === 'string' && verified.jti.length >= 16 && !jtis.has(verified.jti), `${c.role} JWT has unique jti`);
      jtis.add(verified.jti);
      assert(verified.role === c.role, `${c.role} JWT role claim matches`);
      assert(verified.team === loginRes.data.user.team, `${c.role} JWT team claim matches`);
      if (MODE === 'demo') {
        assert(verified.demo === true, `${c.role} DEMO JWT preserves demo:true claim`);
      } else {
        assert(!('demo' in verified), `${c.role} MongoDB JWT does not set demo claim`);
      }

      const meRes = await apiCall('GET', '/api/auth/me', null, loginRes.data.token);
      assert(meRes.status === 200 && meRes.data.user.role === c.role, `${c.role} /api/auth/me accepted standardised token`);

      const dashRes = await apiCall('GET', '/api/dashboard/summary', null, loginRes.data.token);
      assert(dashRes.status === 200, `${c.role} protected route /api/dashboard/summary succeeded`);

      sessions[c.role] = { token: loginRes.data.token, user: loginRes.data.user, decoded: verified };
    }

    const adminSub = String(sessions.ADMIN.user.id);
    const demoExtra = MODE === 'demo' ? { demo: true } : {};

    // 2. Wrong issuer rejected with 401
    const wrongIssToken = jwt.sign(
      { role: 'ADMIN', team: 'ADMIN', ...demoExtra },
      cfg.secret,
      { algorithm: 'HS256', issuer: 'wrong-issuer', audience: cfg.audience, subject: adminSub, jwtid: crypto.randomUUID(), expiresIn: '1h' }
    );
    const wrongIssRes = await apiCall('GET', '/api/auth/me', null, wrongIssToken);
    assert(wrongIssRes.status === 401, `Wrong issuer rejected with HTTP 401 (got ${wrongIssRes.status})`);

    // 3. Wrong audience rejected with 401
    const wrongAudToken = jwt.sign(
      { role: 'ADMIN', team: 'ADMIN', ...demoExtra },
      cfg.secret,
      { algorithm: 'HS256', issuer: cfg.issuer, audience: 'wrong-audience', subject: adminSub, jwtid: crypto.randomUUID(), expiresIn: '1h' }
    );
    const wrongAudRes = await apiCall('GET', '/api/auth/me', null, wrongAudToken);
    assert(wrongAudRes.status === 401, `Wrong audience rejected with HTTP 401 (got ${wrongAudRes.status})`);

    // 4. Expired token rejected with 401
    const expiredToken = jwt.sign(
      { role: 'ADMIN', team: 'ADMIN', ...demoExtra },
      cfg.secret,
      { algorithm: 'HS256', issuer: cfg.issuer, audience: cfg.audience, subject: adminSub, jwtid: crypto.randomUUID(), expiresIn: '-10s' }
    );
    const expiredRes = await apiCall('GET', '/api/auth/me', null, expiredToken);
    assert(expiredRes.status === 401, `Expired token rejected with HTTP 401 (got ${expiredRes.status})`);

    // 5. Invalid signature rejected with 401
    const badSigToken = jwt.sign(
      { role: 'ADMIN', team: 'ADMIN', ...demoExtra },
      'another_completely_different_32plus_char_signing_secret',
      { algorithm: 'HS256', issuer: cfg.issuer, audience: cfg.audience, subject: adminSub, jwtid: crypto.randomUUID(), expiresIn: '1h' }
    );
    const badSigRes = await apiCall('GET', '/api/auth/me', null, badSigToken);
    assert(badSigRes.status === 401, `Invalid signature rejected with HTTP 401 (got ${badSigRes.status})`);

    // 6. Missing subject (sub) rejected with 401
    const missingSubToken = jwt.sign(
      { role: 'ADMIN', team: 'ADMIN', ...demoExtra },
      cfg.secret,
      { algorithm: 'HS256', issuer: cfg.issuer, audience: cfg.audience, jwtid: crypto.randomUUID(), expiresIn: '1h' }
    );
    const missingSubRes = await apiCall('GET', '/api/auth/me', null, missingSubToken);
    assert(missingSubRes.status === 401, `Missing subject (sub) rejected with HTTP 401 (got ${missingSubRes.status})`);

    // 7. Missing jti rejected with 401
    const missingJtiToken = jwt.sign(
      { role: 'ADMIN', team: 'ADMIN', ...demoExtra },
      cfg.secret,
      { algorithm: 'HS256', issuer: cfg.issuer, audience: cfg.audience, subject: adminSub, expiresIn: '1h' }
    );
    const missingJtiRes = await apiCall('GET', '/api/auth/me', null, missingJtiToken);
    assert(missingJtiRes.status === 401, `Missing jti rejected with HTTP 401 (got ${missingJtiRes.status})`);

    // 8. Legacy token `{ id }` without new required claims rejected with 401
    const legacyIdToken = jwt.sign({ id: adminSub }, cfg.secret, { expiresIn: '1h' });
    const legacyIdRes = await apiCall('GET', '/api/auth/me', null, legacyIdToken);
    assert(legacyIdRes.status === 401, `Legacy custom { id } token without required claims rejected with HTTP 401 (got ${legacyIdRes.status})`);

    // 9. Disallowed algorithm (`HS512`) rejected with 401
    const hs512Token = jwt.sign(
      { role: 'ADMIN', team: 'ADMIN', ...demoExtra },
      cfg.secret,
      { algorithm: 'HS512', issuer: cfg.issuer, audience: cfg.audience, subject: adminSub, jwtid: crypto.randomUUID(), expiresIn: '1h' }
    );
    const hs512Res = await apiCall('GET', '/api/auth/me', null, hs512Token);
    assert(hs512Res.status === 401, `Non-HS256 algorithm (HS512) rejected with HTTP 401 (got ${hs512Res.status})`);

    // 10. Tampered role claim (`ADMIN` claim on `WIP_PROTO` subject) rejected with 401
    const forgedRoleToken = jwt.sign(
      { role: 'ADMIN', team: 'ADMIN', ...demoExtra },
      cfg.secret,
      { algorithm: 'HS256', issuer: cfg.issuer, audience: cfg.audience, subject: String(sessions.WIP_PROTO.user.id), jwtid: crypto.randomUUID(), expiresIn: '1h' }
    );
    const forgedRoleRes = await apiCall('GET', '/api/users', null, forgedRoleToken);
    assert(forgedRoleRes.status === 401, `Forged role mismatch against backend user record rejected with HTTP 401 (got ${forgedRoleRes.status})`);

    // 11. Backend RBAC & Cross-team isolation remain strictly enforced
    const protoUsersRes = await apiCall('GET', '/api/users', null, sessions.WIP_PROTO.token);
    assert(protoUsersRes.status === 403, `WIP_PROTO accessing ADMIN /api/users rejected with 403`);

    const protoTeamInvOther = await apiCall('GET', '/api/team-inventory?team=WIP_VIPRA', null, sessions.WIP_PROTO.token);
    assert(protoTeamInvOther.status === 200 && (protoTeamInvOther.data.items || []).every((it) => it.owningTeam === 'WIP_PROTO'), 'WIP_PROTO team query parameter cannot expose WIP_VIPRA stock (backend-enforced scope)');

    const vipraCreateInward = await apiCall('POST', '/api/inventory', { partNumber: 'UNAUTH' }, sessions.WIP_VIPRA.token);
    assert(vipraCreateInward.status === 403, 'WIP_VIPRA blocked from FLA inward creation (403)');

    // 12. Unsupported JWT_ALGORITHM fails startup cleanly
    if (MODE === 'demo') {
      const badAlgStart = spawnSync(process.execPath, [path.join(__dirname, 'src', 'server.js')], {
        cwd: __dirname,
        env: { ...process.env, DEMO_MODE: 'true', NODE_ENV: 'production', JWT_ALGORITHM: 'none' },
        encoding: 'utf8',
      });
      assert(badAlgStart.status !== 0 && String(badAlgStart.stderr || '').includes('FATAL:'), 'Unsupported JWT_ALGORITHM=none fails fast at startup');
    }

    console.log(`\nALL JWT STANDARDISATION CHECKS PASSED (${MODE.toUpperCase()} MODE).`);
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  }
};

runSuite()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\nJWT STANDARDISATION VERIFICATION FAILED:', err);
    process.exit(1);
  });
