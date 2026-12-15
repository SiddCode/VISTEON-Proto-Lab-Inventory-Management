const { isDemoMode } = require('./runtimeMode');

const MIN_JWT_SECRET_LENGTH = 32;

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

/**
 * Validates JWT configuration at server startup so the process fails fast
 * when required environment secrets are missing or too weak.
 */
const validateJwtConfig = () => {
  getJwtSecret({ demo: isDemoMode() });
};

module.exports = {
  MIN_JWT_SECRET_LENGTH,
  getJwtSecret,
  validateJwtConfig,
};
