/**
 * Explicit runtime mode helper.
 * Production Microsoft SQL Server mode is ALWAYS the default.
 * DEMO_MODE runs strictly when process.env.DEMO_MODE === 'true'.
 * Production mode must NEVER silently fall back to in-memory DEMO mode or MongoDB.
 */
const isDemoMode = () => String(process.env.DEMO_MODE || '').toLowerCase() === 'true';

module.exports = {
  isDemoMode,
};
