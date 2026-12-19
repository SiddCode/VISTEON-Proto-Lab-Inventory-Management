const { ensureDemoInitialized, resetDemoStore } = require('./demoStore');
const createDemoCoreRouters = require('./demoAuthRoutes');
const { createDemoInventoryRouters } = require('./demoInventoryRoutes');
const { createDemoRequestRouter } = require('./demoRequestRoutes');
const { createDemoTeamRouters } = require('./demoTeamRoutes');
const { protectDemo, authorizeDemo } = require('./demoMiddleware');
const { logInfo } = require('../config/logger');

/**
 * Mounts all ephemeral in-memory DEMO mode API routes onto the Express app.
 * Invoked ONLY when runtimeMode.isDemoMode() === true (DEMO_MODE=true).
 */
const mountDemoRoutes = (app, authLimiter) => {
  ensureDemoInitialized();

  const core = createDemoCoreRouters();
  const inv = createDemoInventoryRouters();
  const reqRouter = createDemoRequestRouter();
  const team = createDemoTeamRouters();

  app.use('/api/demo', core.demoControlRouter);
  app.use('/api/auth', authLimiter, core.authRouter);
  app.use('/api/users', core.usersRouter);
  app.use('/api/settings', core.settingsRouter);

  app.use('/api/inventory', inv.inventoryRouter);
  app.use('/api/stock', inv.stockRouter);
  app.use('/api/dashboard', inv.dashboardRouter);
  app.use('/api/availability', inv.availabilityRouter);
  app.use('/api/reports', inv.reportsRouter);

  app.use('/api/requests', reqRouter);

  app.use('/api/team-inventory', team.teamInventoryRouter);
  app.use('/api/team-locations', team.teamLocationsRouter);
  app.use('/api/issue-history', team.issueHistoryRouter);
  app.use('/api/notifications', team.notificationsRouter);

  // Guard /api/seed in DEMO mode: only ADMIN can reset ephemeral demo state
  app.post('/api/seed', protectDemo, authorizeDemo('ADMIN'), (req, res) => {
    const forceReset = req.query.reset === 'true';
    if (forceReset) {
      resetDemoStore();
    }
    res.json({
      success: true,
      mode: 'DEMO',
      message: forceReset
        ? 'System data reset to baseline records.'
        : 'System data store verified.',
    });
  });

  logInfo('STARTUP', 'Mounted VISTEON DEMO Mode routes (ephemeral in-memory storage; zero database persistence)', {
    mode: 'DEMO',
  });
};

module.exports = { mountDemoRoutes };
