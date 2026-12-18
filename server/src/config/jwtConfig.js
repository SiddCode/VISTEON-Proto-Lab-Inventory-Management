const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { isDemoMode } = require('./runtimeMode');
const { USER_ROLES, ROLE_TO_TEAM } = require('./constants');

const MIN_JWT_SECRET_LENGTH = 32;
const DEFAULT_JWT_ISSUER = 'visteon-inventory-auth';
const DEFAULT_JWT_AUDIENCE = 'visteon-inventory-api';
const DEFAULT_JWT_ALGORITHM = 'HS256';
const PERMITTED_JWT_ALGORITHMS = ['HS256'];
const DEFAULT_JWT_EXPIRES_IN = '7d';

/**
 * Resolves and validates the environment-provided JWT signing secret.
 * Never falls back to a predictable hardcoded string and never logs the secret value.
 */
const getJwtSecret = ({ demo = isDemoMode() } = {}) => {
  const raw = demo
    ? process.env.DEMO_JWT_SECRET || process.env.JWT_SECRET
    : process.env.JWT_SECRET;

  const secret = typeof raw === 'string' ? raw.trim() : '';

  if (!secret) {
    throw new Error(
      demo
        ? 'FATAL: Missing DEMO_JWT_SECRET or JWT_SECRET environment variable for DEMO mode.'
        : 'FATAL: Missing JWT_SECRET environment variable.'
    );
  }

  if (secret.length < MIN_JWT_SECRET_LENGTH) {
    throw new Error(
      `FATAL: JWT secret must be at least ${MIN_JWT_SECRET_LENGTH} characters long.`
    );
  }

  return secret;
};

const getJwtIssuer = () => {
  const raw = process.env.JWT_ISSUER;
  if (raw !== undefined && typeof raw === 'string' && !raw.trim()) {
    throw new Error('FATAL: JWT_ISSUER environment variable cannot be empty when specified.');
  }
  return (typeof raw === 'string' && raw.trim()) || DEFAULT_JWT_ISSUER;
};

const getJwtAudience = () => {
  const raw = process.env.JWT_AUDIENCE;
  if (raw !== undefined && typeof raw === 'string' && !raw.trim()) {
    throw new Error('FATAL: JWT_AUDIENCE environment variable cannot be empty when specified.');
  }
  return (typeof raw === 'string' && raw.trim()) || DEFAULT_JWT_AUDIENCE;
};

const getJwtAlgorithm = () => {
  const raw = process.env.JWT_ALGORITHM;
  const algorithm =
    typeof raw === 'string' && raw.trim() ? raw.trim() : DEFAULT_JWT_ALGORITHM;

  if (!PERMITTED_JWT_ALGORITHMS.includes(algorithm)) {
    throw new Error(
      `FATAL: Unsupported JWT_ALGORITHM '${algorithm}'. Only ${PERMITTED_JWT_ALGORITHMS.join(', ')} is permitted.`
    );
  }

  return algorithm;
};

const getJwtExpiresIn = () => {
  const raw = process.env.JWT_EXPIRES_IN;
  if (raw !== undefined && typeof raw === 'string' && !raw.trim()) {
    throw new Error('FATAL: JWT_EXPIRES_IN environment variable cannot be empty when specified.');
  }
  return (typeof raw === 'string' && raw.trim()) || DEFAULT_JWT_EXPIRES_IN;
};

const getJwtConfig = ({ demo = isDemoMode() } = {}) => {
  const algorithm = getJwtAlgorithm();
  return {
    secret: getJwtSecret({ demo }),
    issuer: getJwtIssuer(),
    audience: getJwtAudience(),
    algorithm,
    algorithms: [...PERMITTED_JWT_ALGORITHMS],
    expiresIn: getJwtExpiresIn(),
    demo: Boolean(demo),
  };
};

/**
 * Validates JWT configuration at server startup so the process fails fast
 * when required environment secrets or parameters are missing or invalid.
 */
const validateJwtConfig = () => {
  getJwtConfig({ demo: isDemoMode() });
};

/**
 * Extracts a Bearer token from an HTTP Authorization header.
 */
const extractBearerToken = (authHeader) => {
  if (typeof authHeader !== 'string') return null;
  const match = authHeader.match(/^\s*Bearer\s+(\S+)\s*$/i);
  return match ? match[1] : null;
};

/**
 * Signs a standardised access token using centralised issuer, audience, algorithm,
 * expiration policy, unique jti, subject (sub), role, team, and optional demo claim.
 */
const signAccessToken = (user, { demo = isDemoMode() } = {}) => {
  const subjectId = user && (user._id || user.id);
  if (!subjectId || !String(subjectId).trim()) {
    throw new Error('Cannot sign JWT access token without a valid user subject ID.');
  }

  if (!user.role || !USER_ROLES.includes(user.role)) {
    throw new Error('Cannot sign JWT access token without an authorized VISTEON role.');
  }

  const config = getJwtConfig({ demo });
  const resolvedTeam = user.team || ROLE_TO_TEAM[user.role] || '';
  const payload = {
    role: user.role,
    ...(resolvedTeam ? { team: resolvedTeam } : {}),
    ...(config.demo ? { demo: true } : {}),
  };

  return jwt.sign(payload, config.secret, {
    algorithm: config.algorithm,
    issuer: config.issuer,
    audience: config.audience,
    subject: String(subjectId),
    jwtid: crypto.randomUUID(),
    expiresIn: config.expiresIn,
  });
};

/**
 * Verifies a JWT access token strictly against algorithm, signature, issuer,
 * audience, expiration, and required standard claims (sub, jti, iat, exp, role).
 */
const verifyAccessToken = (token, { demo = isDemoMode() } = {}) => {
  if (!token || typeof token !== 'string') {
    throw new Error('Missing JWT access token.');
  }

  const config = getJwtConfig({ demo });
  const decoded = jwt.verify(token, config.secret, {
    algorithms: config.algorithms,
    issuer: config.issuer,
    audience: config.audience,
    ignoreExpiration: false,
  });

  if (!decoded || typeof decoded !== 'object') {
    throw new Error('Invalid JWT payload.');
  }

  if (typeof decoded.sub !== 'string' || !decoded.sub.trim()) {
    throw new Error('Token missing required subject (sub) claim.');
  }

  if (typeof decoded.jti !== 'string' || !decoded.jti.trim()) {
    throw new Error('Token missing required token identifier (jti) claim.');
  }

  if (typeof decoded.iat !== 'number' || typeof decoded.exp !== 'number') {
    throw new Error('Token missing required timestamp claims (iat/exp).');
  }

  if (decoded.iss !== config.issuer || decoded.aud !== config.audience) {
    throw new Error('Token issuer or audience mismatch.');
  }

  if (typeof decoded.role !== 'string' || !USER_ROLES.includes(decoded.role)) {
    throw new Error('Token missing valid role claim.');
  }

  if (config.demo && decoded.demo !== true) {
    throw new Error('Production token cannot be used in DEMO mode.');
  }

  if (!config.demo && decoded.demo === true) {
    throw new Error('DEMO token cannot be used in non-demo mode.');
  }

  return decoded;
};

module.exports = {
  MIN_JWT_SECRET_LENGTH,
  DEFAULT_JWT_ISSUER,
  DEFAULT_JWT_AUDIENCE,
  DEFAULT_JWT_ALGORITHM,
  PERMITTED_JWT_ALGORITHMS,
  DEFAULT_JWT_EXPIRES_IN,
  getJwtSecret,
  getJwtIssuer,
  getJwtAudience,
  getJwtAlgorithm,
  getJwtExpiresIn,
  getJwtConfig,
  validateJwtConfig,
  extractBearerToken,
  signAccessToken,
  verifyAccessToken,
};
