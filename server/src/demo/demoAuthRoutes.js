const express = require('express');
const bcrypt = require('bcryptjs');
const { USER_ROLES, ROLE_TO_TEAM, FIXED_TEAM_ACCOUNTS } = require('../config/constants');
const {
  ensureDemoInitialized,
  resetDemoStore,
  getPublicDemoAccountsList,
} = require('./demoStore');
const { generateDemoToken, protectDemo, authorizeDemo } = require('./demoMiddleware');
const { logInfo, logWarn, setRequestActorContext } = require('../config/logger');

const createDemoCoreRouters = () => {
  // 1. /api/auth
  const authRouter = express.Router();

  authRouter.post('/login', async (req, res) => {
    const store = ensureDemoInitialized();
    const { email, password } = req.body || {};
    const cleanEmail = email ? String(email).toLowerCase().trim() : '';

    if (!cleanEmail || !password) {
      logWarn('AUTH', 'Demo login rejected: missing email or password', { reason: 'MISSING_CREDENTIALS' });
      return res.status(400).json({
        success: false,
        message: 'Please provide email and password',
      });
    }

    const user = store.users.find((u) => u.email === cleanEmail);
    if (!user) {
      logWarn('AUTH', 'Demo login failed: user not found', { email: cleanEmail, reason: 'USER_NOT_FOUND' });
      return res.status(401).json({
        success: false,
        message: 'Invalid login credentials. User not found.',
      });
    }

    if (!user.active) {
      logWarn('AUTH', 'Demo login failed: account deactivated', {
        actorId: String(user._id),
        role: user.role,
        email: cleanEmail,
        reason: 'ACCOUNT_DEACTIVATED',
      });
      return res.status(403).json({
        success: false,
        message: 'This account has been deactivated. Contact ADMIN.',
      });
    }

    if (!USER_ROLES.includes(user.role)) {
      return res.status(403).json({
        success: false,
        message: 'This account does not belong to one of the 5 authorized VISTEON teams.',
      });
    }

    const isMatch = await bcrypt.compare(String(password), user.password);
    if (!isMatch) {
      logWarn('AUTH', 'Demo login failed: incorrect password', {
        actorId: String(user._id),
        role: user.role,
        email: cleanEmail,
        reason: 'INVALID_PASSWORD',
      });
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password.',
      });
    }

    const token = generateDemoToken(user);
    const resolvedTeam = user.team || ROLE_TO_TEAM[user.role];

    setRequestActorContext({ _id: user._id, role: user.role, team: resolvedTeam });
    logInfo('AUTH', 'User authenticated successfully', {
      actorId: String(user._id),
      role: user.role,
      team: resolvedTeam,
      email: cleanEmail,
      mode: 'DEMO',
    });

    return res.status(200).json({
      success: true,
      mode: 'DEMO',
      token,
      user: {
        id: user._id,
        accountKey: user.accountKey || user.role,
        name: user.name,
        email: user.email,
        role: user.role,
        team: resolvedTeam,
      },
    });
  });

  authRouter.get('/me', protectDemo, (req, res) => {
    return res.json({
      success: true,
      mode: 'DEMO',
      user: {
        id: req.user._id,
        accountKey: req.user.accountKey || req.user.role,
        name: req.user.name,
        email: req.user.email,
        role: req.user.role,
        team: req.user.team || ROLE_TO_TEAM[req.user.role],
      },
    });
  });

  authRouter.post('/register', protectDemo, authorizeDemo('ADMIN'), (_req, res) => {
    return res.status(403).json({
      success: false,
      message:
        'Arbitrary user registration is disabled. Only the 5 fixed team accounts are permitted.',
    });
  });

  authRouter.put('/profile', protectDemo, async (req, res) => {
    const store = ensureDemoInitialized();
    const user = store.users.find((u) => u._id === req.user._id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    if (req.body.role || req.body.team || req.body.accountKey) {
      return res.status(403).json({
        success: false,
        message: 'Users are not permitted to change their assigned role or team.',
      });
    }

    if (req.body.name) {
      user.name = String(req.body.name).trim();
    }

    if (req.body.newPassword) {
      if (!req.body.currentPassword) {
        return res.status(400).json({
          success: false,
          message: 'Current password is required to change password',
        });
      }
      const isMatch = await bcrypt.compare(String(req.body.currentPassword), user.password);
      if (!isMatch) {
        return res.status(400).json({ success: false, message: 'Incorrect current password' });
      }
      if (String(req.body.newPassword).length < 6) {
        return res.status(400).json({
          success: false,
          message: 'New password must be at least 6 characters long.',
        });
      }
      user.password = bcrypt.hashSync(String(req.body.newPassword), 8);
    }

    user.updatedAt = new Date();
    return res.json({
      success: true,
      message: 'Profile updated successfully.',
      user: {
        id: user._id,
        accountKey: user.accountKey || user.role,
        name: user.name,
        email: user.email,
        role: user.role,
        team: user.team || ROLE_TO_TEAM[user.role],
      },
    });
  });

  // 2. /api/users (ADMIN only)
  const usersRouter = express.Router();
  usersRouter.use(protectDemo, authorizeDemo('ADMIN'));

  usersRouter.get('/', (_req, res) => {
    const store = ensureDemoInitialized();
    const order = FIXED_TEAM_ACCOUNTS.map((a) => a.accountKey);
    const safeUsers = store.users
      .map(({ password: _p, ...u }) => u)
      .sort((a, b) => order.indexOf(a.accountKey) - order.indexOf(b.accountKey));

    res.json({
      success: true,
      users: safeUsers,
      fixedSlots: FIXED_TEAM_ACCOUNTS.map((a) => ({
        accountKey: a.accountKey,
        role: a.role,
        team: a.team,
        defaultName: a.defaultName,
      })),
    });
  });

  usersRouter.post('/', (_req, res) => {
    return res.status(403).json({
      success: false,
      message:
        'Additional teams or arbitrary user accounts are not permitted. Only the 5 fixed accounts are supported.',
    });
  });

  usersRouter.patch('/:id', (req, res) => {
    const store = ensureDemoInitialized();
    const targetUser = store.users.find((u) => String(u._id) === String(req.params.id));
    if (!targetUser || !USER_ROLES.includes(targetUser.role)) {
      return res.status(404).json({ success: false, message: 'Fixed team account not found.' });
    }

    const { name, email, active, newPassword, role, team, accountKey } = req.body || {};
    if (
      (role && role !== targetUser.role) ||
      (team && team !== targetUser.team) ||
      (accountKey && accountKey !== targetUser.accountKey)
    ) {
      return res.status(403).json({
        success: false,
        message: 'Team and role identity are fixed and cannot be changed.',
      });
    }

    if (name !== undefined && String(name).trim()) {
      targetUser.name = String(name).trim();
    }
    if (email !== undefined && String(email).trim()) {
      const cleanEmail = String(email).toLowerCase().trim();
      const conflict = store.users.find((u) => u.email === cleanEmail && u._id !== targetUser._id);
      if (conflict) {
        return res.status(400).json({
          success: false,
          message: `Email '${cleanEmail}' is already in use by another account.`,
        });
      }
      targetUser.email = cleanEmail;
    }
    if (active !== undefined) {
      if (targetUser.role === 'ADMIN' && active === false) {
        return res.status(400).json({
          success: false,
          message: 'The primary ADMIN account cannot be deactivated.',
        });
      }
      targetUser.active = Boolean(active);
    }
    if (newPassword !== undefined && String(newPassword).trim() !== '') {
      if (String(newPassword).length < 6) {
        return res.status(400).json({
          success: false,
          message: 'New password must be at least 6 characters long.',
        });
      }
      targetUser.password = bcrypt.hashSync(String(newPassword), 8);
    }

    targetUser.updatedAt = new Date();
    logInfo('AUTH', 'Fixed team account updated by ADMIN', {
      actorId: String(req.user._id),
      targetUserId: String(targetUser._id),
      targetRole: targetUser.role,
      active: targetUser.active,
      passwordReset: Boolean(newPassword && String(newPassword).trim() !== ''),
    });
    return res.json({
      success: true,
      message: `Account ${targetUser.team} (${targetUser.email}) updated successfully.`,
      user: {
        _id: targetUser._id,
        accountKey: targetUser.accountKey,
        name: targetUser.name,
        email: targetUser.email,
        role: targetUser.role,
        team: targetUser.team,
        active: targetUser.active,
        updatedAt: targetUser.updatedAt,
      },
    });
  });

  // 3. /api/settings
  const settingsRouter = express.Router();
  settingsRouter.get('/', protectDemo, authorizeDemo('ADMIN', 'FLA'), (_req, res) => {
    const store = ensureDemoInitialized();
    res.json({
      success: true,
      mode: 'DEMO',
      settings: store.settings,
      systemStats: {
        activeUsers: store.users.filter((u) => u.active).length,
        totalInventoryRecords: store.inventoryRecords.filter((r) => r.active).length,
        totalTransactions: store.transactions.length,
        nodeVersion: process.version,
        uptimeSeconds: Math.floor(process.uptime()),
      },
    });
  });

  settingsRouter.patch('/', protectDemo, authorizeDemo('ADMIN'), (req, res) => {
    const store = ensureDemoInitialized();
    const { companyName, defaultBoxPrefix, lowStockThreshold, allowedPrograms } = req.body || {};
    if (companyName) store.settings.companyName = String(companyName).trim();
    if (defaultBoxPrefix) store.settings.defaultBoxPrefix = String(defaultBoxPrefix).trim();
    if (lowStockThreshold !== undefined) store.settings.lowStockThreshold = Number(lowStockThreshold);
    if (Array.isArray(allowedPrograms)) store.settings.allowedPrograms = allowedPrograms;
    store.settings.updatedAt = new Date();
    res.json({
      success: true,
      message: 'Settings updated successfully.',
      settings: store.settings,
    });
  });

  // 4. /api/demo (Public credential list ONLY when DEMO_MODE is active; RESET strictly ADMIN-only!)
  const demoControlRouter = express.Router();
  demoControlRouter.get('/accounts', (_req, res) => {
    res.json({
      success: true,
      mode: 'DEMO',
      ephemeral: true,
      accounts: getPublicDemoAccountsList(),
    });
  });

  // Strictly ADMIN-authenticated reset endpoint (Safeguard #1 & #7)
  demoControlRouter.post('/reset', protectDemo, authorizeDemo('ADMIN'), (_req, res) => {
    const fresh = resetDemoStore();
    res.json({
      success: true,
      mode: 'DEMO',
      message: 'Environment reset to baseline records.',
      lastResetAt: fresh.lastResetAt,
    });
  });

  return {
    authRouter,
    usersRouter,
    settingsRouter,
    demoControlRouter,
  };
};

module.exports = createDemoCoreRouters;
