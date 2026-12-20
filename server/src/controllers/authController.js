const { getDbHealth } = require('../config/db');
const userRepo = require('../repositories/userRepository');
const { USER_ROLES, ROLE_TO_TEAM } = require('../config/constants');
const { signAccessToken } = require('../config/jwtConfig');
const { logInfo, logWarn, logError, setRequestActorContext } = require('../config/logger');

const generateToken = (user) => signAccessToken(user, { demo: false });

// @desc    Auth user & get token
// @route   POST /api/auth/login
// @access  Public
const login = async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const cleanEmail = email ? String(email).toLowerCase().trim() : '';

    if (!cleanEmail || !password) {
      logWarn('AUTH', 'Login rejected: missing email or password', { reason: 'MISSING_CREDENTIALS' });
      return res.status(400).json({
        success: false,
        message: 'Please provide email and password',
      });
    }

    // Check SQL Server health before querying
    const dbHealth = await getDbHealth();
    if (dbHealth.readyState !== 1) {
      logError('DATABASE', 'Login rejected: SQL Server database unavailable', {
        status: dbHealth.status,
        host: dbHealth.host,
        database: dbHealth.name,
      });
      return res.status(503).json({
        success: false,
        message: 'Database service is temporarily unavailable. Please try again shortly.',
      });
    }

    const user = await userRepo.findByEmail(cleanEmail, { includePassword: true });

    if (!user) {
      logWarn('AUTH', 'Login failed: user not found', { email: cleanEmail, reason: 'USER_NOT_FOUND' });
      return res.status(401).json({
        success: false,
        message: 'Invalid credentials. User not found.',
      });
    }

    if (!user.active) {
      logWarn('AUTH', 'Login failed: account deactivated', {
        actorId: String(user._id),
        role: user.role,
        email: cleanEmail,
        reason: 'ACCOUNT_DEACTIVATED',
      });
      return res.status(403).json({
        success: false,
        message: 'This account has been deactivated. Please contact administrator.',
      });
    }

    if (!USER_ROLES.includes(user.role)) {
      logWarn('AUTH', 'Login failed: invalid team role', {
        actorId: String(user._id),
        email: cleanEmail,
        reason: 'INVALID_TEAM_ROLE',
      });
      return res.status(403).json({
        success: false,
        message: 'This account does not belong to one of the 5 authorized VISTEON teams.',
      });
    }

    const isMatch = await userRepo.verifyPassword(password, user.password);
    if (!isMatch) {
      logWarn('AUTH', 'Login failed: incorrect password', {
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

    const token = generateToken(user);
    const resolvedTeam = user.team || ROLE_TO_TEAM[user.role];

    setRequestActorContext({ _id: user._id, role: user.role, team: resolvedTeam });
    logInfo('AUTH', 'User authenticated successfully', {
      actorId: String(user._id),
      role: user.role,
      team: resolvedTeam,
      email: cleanEmail,
    });

    res.setHeader('Content-Type', 'application/json');

    return res.status(200).json({
      success: true,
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
  } catch (err) {
    logError('AUTH', 'Unexpected exception during login', {
      errorName: err?.name || 'Error',
      errorMessage: err?.message || 'Auth exception',
      stack: err?.stack,
    });
    return res.status(500).json({
      success: false,
      message: 'An unexpected server error occurred during authentication. Please try again.',
      error: process.env.NODE_ENV === 'development' ? err.message : undefined,
    });
  }
};

// @desc    Get current logged in user
// @route   GET /api/auth/me
// @access  Private
const getMe = async (req, res, next) => {
  try {
    const user = req.user || (await userRepo.findById(req.user?.id || req.user?._id));
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'User session not found',
      });
    }

    res.json({
      success: true,
      user: {
        id: user._id,
        accountKey: user.accountKey || user.role,
        name: user.name,
        email: user.email,
        role: user.role,
        team: user.team || ROLE_TO_TEAM[user.role],
      },
    });
  } catch (err) {
    next(err);
  }
};

const registerBlocked = async (_req, res) => {
  logWarn('AUTH', 'Blocked public registration attempt');
  return res.status(403).json({
    success: false,
    message: 'Public registration is disabled. VISTEON supports only the 5 authorized accounts managed by ADMIN.',
  });
};

const getUsers = async (_req, res, next) => {
  try {
    const users = await userRepo.findFixedUsers(USER_ROLES);
    res.json({ success: true, users });
  } catch (err) {
    next(err);
  }
};

const createUser = async (_req, res) => {
  return res.status(403).json({
    success: false,
    message:
      'Additional teams or arbitrary accounts are not permitted. Only the 5 fixed accounts (ADMIN, FLA, WIP PROTO, WIP VIPRA, WIP WARRANTY) exist.',
  });
};

const updateProfile = async (req, res, next) => {
  try {
    const userId = req.user?.id || req.user?._id;
    const currentUser = await userRepo.findById(userId, { includePassword: true });
    if (!currentUser) {
      return res.status(404).json({ success: false, message: 'User account not found.' });
    }

    const { name, currentPassword, newPassword } = req.body || {};
    const updates = {};
    if (name !== undefined && String(name).trim()) {
      updates.name = String(name).trim();
    }

    if (newPassword !== undefined && String(newPassword).trim() !== '') {
      if (!currentPassword) {
        return res.status(400).json({
          success: false,
          message: 'Current password is required to change your password.',
        });
      }
      const match = await userRepo.verifyPassword(currentPassword, currentUser.password);
      if (!match) {
        return res.status(401).json({
          success: false,
          message: 'Current password is incorrect.',
        });
      }
      if (String(newPassword).length < 6) {
        return res.status(400).json({
          success: false,
          message: 'New password must be at least 6 characters long.',
        });
      }
      updates.newPassword = String(newPassword);
    }

    const updated = await userRepo.updateUser(currentUser._id, updates);
    return res.json({
      success: true,
      message: 'Profile updated successfully.',
      user: {
        id: updated._id,
        accountKey: updated.accountKey || updated.role,
        name: updated.name,
        email: updated.email,
        role: updated.role,
        team: updated.team || ROLE_TO_TEAM[updated.role],
      },
    });
  } catch (err) {
    next(err);
  }
};

const logout = async (_req, res) => {
  return res.json({ success: true, message: 'Logged out successfully' });
};

module.exports = {
  login,
  getMe,
  register: registerBlocked,
  registerBlocked,
  updateProfile,
  logout,
  getUsers,
  createUser,
};
