/**
 * Explicit runtime mode helper.
 * Production MongoDB mode is ALWAYS the default.
 * DEMO_MODE runs strictly when process.env.DEMO_MODE === 'true'.
 * Production mode must NEVER silently fall back to in-memory DEMO mode.
 */
const isDemoMode = () => String(process.env.DEMO_MODE || '').toLowerCase() === 'true';

module.exports = {
  isDemoMode,
};
