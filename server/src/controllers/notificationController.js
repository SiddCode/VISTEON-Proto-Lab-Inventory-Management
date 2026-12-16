const Notification = require('../models/Notification');
const User = require('../models/User');
const { WIP_ROLES, TEAM_DISPLAY_TO_KEY, USER_ROLES } = require('../config/constants');

/**
 * Helper to persistently create an idempotent notification targeted at a specific WIP team
 * (using the authoritative team identity looked up from User accounts, never a frontend-supplied ID).
 */
const createTeamNotification = async ({
  inventoryRecord,
  actorUser,
  destinationTeam,
  destinationTeamLabel,
  dedupeKey,
  customMessage,
}) => {
  if (!destinationTeam || !WIP_ROLES.includes(destinationTeam)) return null;

  const recipientUser = await User.findOne({ role: destinationTeam, active: true }).select('_id name role team');
  const itemName = (inventoryRecord.remarks && inventoryRecord.remarks.trim()) || inventoryRecord.partNumber;
  const message = customMessage || `FLA added a new item for ${destinationTeamLabel}.`;

  const payload = {
    recipientTeam: destinationTeam,
    recipientTeamLabel: destinationTeamLabel,
    recipientUser: recipientUser?._id || null,
    type: 'FLA_ITEM_ASSIGNED',
    title: `New Item for ${destinationTeamLabel}`,
    message,
    inventoryRecord: inventoryRecord._id,
    itemName,
    partNumber: inventoryRecord.partNumber,
    mpn: inventoryRecord.mpn,
    trackingId: inventoryRecord.trackingId,
    barcode: inventoryRecord.barcode || '',
    program: inventoryRecord.program,
    quantity: inventoryRecord.availableQuantity || 0,
    createdBy: actorUser?._id || null,
    createdByName: actorUser?.name || 'FLA',
    createdByTeam: actorUser?.team || actorUser?.role || 'FLA',
    read: false,
  };

  if (dedupeKey) {
    // Upsert by unique dedupeKey so retries/duplicate imports never generate duplicate notifications
    const doc = await Notification.findOneAndUpdate(
      { dedupeKey },
      { $setOnInsert: { ...payload, dedupeKey } },
      { upsert: true, new: true }
    );
    return doc;
  }

  return Notification.create(payload);
};

// @desc    Get team-scoped notifications (WIP teams see ONLY their own; ADMIN/FLA can view all or filter by team)
// @route   GET /api/notifications
// @access  Private (All 5 roles)
const getNotifications = async (req, res, next) => {
  try {
    const role = req.user.role;
    const isWip = WIP_ROLES.includes(role);
    const { team = 'ALL', unreadOnly = 'false', limit = 30 } = req.query;

    const query = {};
    if (isWip) {
      query.recipientTeam = role;
    } else if (team && team !== 'ALL') {
      const normalized = TEAM_DISPLAY_TO_KEY[String(team).trim()] || String(team).trim().toUpperCase();
      if (USER_ROLES.includes(normalized)) {
        query.recipientTeam = normalized;
      }
    }

    const unreadScopeQuery = { ...query, read: false };
    if (unreadOnly === 'true') {
      query.read = false;
    }

    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 30));

    const [notifications, unreadCount] = await Promise.all([
      Notification.find(query).sort({ createdAt: -1 }).limit(limitNum).lean(),
      Notification.countDocuments(unreadScopeQuery),
    ]);

    res.json({
      success: true,
      notifications,
      unreadCount,
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Mark a single notification as read (enforces WIP team isolation)
// @route   PATCH /api/notifications/:id/read
// @access  Private (Owning team or ADMIN/FLA)
const markNotificationRead = async (req, res, next) => {
  try {
    const notif = await Notification.findById(req.params.id);
    if (!notif) {
      return res.status(404).json({ success: false, message: 'Notification not found' });
    }

    const role = req.user.role;
    if (WIP_ROLES.includes(role) && notif.recipientTeam !== role) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You cannot access another team notification.',
      });
    }

    if (!notif.read) {
      notif.read = true;
      notif.readAt = new Date();
      notif.readBy = req.user._id;
      await notif.save();
    }

    const unreadQuery = WIP_ROLES.includes(role) ? { recipientTeam: role, read: false } : { read: false };
    const unreadCount = await Notification.countDocuments(unreadQuery);

    res.json({
      success: true,
      notification: notif,
      unreadCount,
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Mark all notifications for the user's scoped team as read
// @route   PATCH /api/notifications/read-all
// @access  Private
const markAllNotificationsRead = async (req, res, next) => {
  try {
    const role = req.user.role;
    const isWip = WIP_ROLES.includes(role);
    const filter = isWip ? { recipientTeam: role, read: false } : { read: false };

    await Notification.updateMany(filter, {
      $set: {
        read: true,
        readAt: new Date(),
        readBy: req.user._id,
      },
    });

    res.json({
      success: true,
      unreadCount: 0,
    });
  } catch (err) {
    next(err);
  }
};

module.exports = {
  createTeamNotification,
  getNotifications,
  markNotificationRead,
  markAllNotificationsRead,
};
