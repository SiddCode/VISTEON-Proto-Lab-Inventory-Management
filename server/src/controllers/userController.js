const User = require('../models/User');
const { FIXED_TEAM_ACCOUNTS, USER_ROLES } = require('../config/constants');
const { logInfo } = require('../config/logger');

// @desc    Get the 5 fixed VISTEON team accounts (ADMIN only)
// @route   GET /api/users
// @access  Private/Admin
const getUsers = async (req, res, next) => {
  try {
    const users = await User.find({ role: { $in: USER_ROLES }, accountKey: { $in: USER_ROLES } })
      .select('-password')
      .sort({ createdAt: 1 })
      .lean();

    // Order strictly by the 5 fixed account slots
    const order = FIXED_TEAM_ACCOUNTS.map((a) => a.accountKey);
    users.sort((a, b) => order.indexOf(a.accountKey) - order.indexOf(b.accountKey));

    res.json({
      success: true,
      users,
      fixedSlots: FIXED_TEAM_ACCOUNTS.map((a) => ({
        accountKey: a.accountKey,
        role: a.role,
        team: a.team,
        defaultName: a.defaultName,
      })),
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Block creating arbitrary / additional users beyond the 5 fixed accounts
// @route   POST /api/users
// @access  Private/Admin
const createUserBlocked = async (req, res) => {
  return res.status(403).json({
    success: false,
    message:
      'Additional teams or arbitrary user accounts are not permitted. Only the 5 fixed accounts (ADMIN, FLA, WIP PROTO, WIP VIPRA, WIP WARRANTY) are supported.',
  });
};

// @desc    Manage one of the 5 fixed accounts (name, email, active status, password reset) — role/team immutable!
// @route   PATCH /api/users/:id
// @access  Private/Admin
const updateFixedUser = async (req, res, next) => {
  try {
    const targetUser = await User.findById(req.params.id).select('+password');
    if (!targetUser || !USER_ROLES.includes(targetUser.role)) {
      return res.status(404).json({
        success: false,
        message: 'Fixed team account not found.',
      });
    }

    const { name, email, active, newPassword, role, team, accountKey } = req.body || {};

    // Reject attempts to alter team/role identity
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
      const conflict = await User.findOne({ email: cleanEmail, _id: { $ne: targetUser._id } });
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
      targetUser.password = String(newPassword);
    }

    await targetUser.save();

    logInfo('AUTH', 'Fixed team account updated by ADMIN', {
      actorId: req.user ? String(req.user._id) : null,
      targetUserId: String(targetUser._id),
      targetRole: targetUser.role,
      active: targetUser.active,
      passwordReset: Boolean(newPassword && String(newPassword).trim() !== ''),
    });

    res.json({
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
  } catch (err) {
    next(err);
  }
};

module.exports = {
  getUsers,
  createUserBlocked,
  updateFixedUser,
};
