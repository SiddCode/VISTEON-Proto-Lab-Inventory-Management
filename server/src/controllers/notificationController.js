const Notification = require('../models/Notification');
const User = require('../models/User');
const {
  INVENTORY_TEAMS,
  WIP_ROLES,
  BALANCE_OWNING_TEAMS,
  TEAM_DISPLAY_TO_KEY,
  ROLE_TO_TEAM,
  USER_ROLES,
  READ_NOTIFICATION_TTL_DAYS,
  READ_NOTIFICATION_TTL_MS,
} = require('../config/constants');

/**
 * Deletes read notifications older than 7 days deterministically (complementing MongoDB TTL index).
 * Unread notifications are never deleted.
 */
const pruneExpiredReadNotifications = async () => {
  const cutoff = new Date(Date.now() - READ_NOTIFICATION_TTL_MS);
  await Notification.deleteMany({
    read: true,
    readAt: { $lte: cutoff },
  });
};

/**
 * Helper to persistently create an idempotent notification targeted at a specific team
 * (FLA, WIP_PROTO, WIP_VIPRA, WIP_WARRANTY) using the authoritative team key.
 */
const createTeamNotification = async ({
  inventoryRecord,
  actorUser,
  sourceTeam = 'FLA',
  recipientTeam,
  recipientTeamLabel,
  destinationTeam,
  destinationTeamLabel,
  quantity,
  poNumber = '',
  supplierName = '',
  supplierLocation = '',
  storageBox = '',
  remarks = '',
  transferId = '',
  requestId = '',
  cancellationReason = '',
  transactionId = '',
  transactionDate = null,
  type = 'FLA_ITEM_ASSIGNED',
  title = '',
  dedupeKey,
  customMessage,
}) => {
  const targetRecipient = recipientTeam || destinationTeam;
  if (!targetRecipient || !BALANCE_OWNING_TEAMS.includes(targetRecipient)) return null;

  const targetRecipientLabel = recipientTeamLabel || ROLE_TO_TEAM[targetRecipient] || targetRecipient;
  const displayDestTeam = destinationTeam || targetRecipient;
  const displayDestLabel = destinationTeamLabel || ROLE_TO_TEAM[displayDestTeam] || displayDestTeam;
  const srcKey = sourceTeam || actorUser?.role || 'FLA';
  const srcLabel = ROLE_TO_TEAM[srcKey] || srcKey;

  const recipientUser = USER_ROLES.includes(targetRecipient)
    ? await User.findOne({ role: targetRecipient, active: true }).select('_id name role team')
    : null;
  const itemName = (inventoryRecord?.remarks && inventoryRecord.remarks.trim()) || inventoryRecord?.partNumber || '';
  const qtyNum = quantity !== undefined ? Number(quantity) : (inventoryRecord?.availableQuantity || 0);
  const cleanPo = String(poNumber || inventoryRecord?.poNumber || '').trim().toUpperCase();
  const message = customMessage || `${srcLabel} added a new item for ${displayDestLabel}.`;

  const payload = {
    recipientTeam: targetRecipient,
    recipientTeamLabel: targetRecipientLabel,
    recipientUser: recipientUser?._id || null,
    type,
    title: title || `New Item for ${displayDestLabel}`,
    message,
    inventoryRecord: inventoryRecord?._id || null,
    itemName,
    partNumber: inventoryRecord?.partNumber || '',
    mpn: inventoryRecord?.mpn || '',
    trackingId: inventoryRecord?.trackingId || '',
    barcode: inventoryRecord?.barcode || '',
    program: inventoryRecord?.program || '',
    poNumber: cleanPo,
    quantity: qtyNum,
    createdBy: actorUser?._id || null,
    createdByName: actorUser?.name || srcLabel,
    createdByTeam: srcKey,
    createdByTeamLabel: srcLabel,
    destinationTeam: displayDestTeam,
    destinationTeamLabel: displayDestLabel,
    supplierName: supplierName ? String(supplierName).trim() : '',
    supplierLocation: supplierLocation ? String(supplierLocation).trim() : '',
    storageBox: storageBox ? String(storageBox).trim() : '',
    remarks: remarks ? String(remarks).trim() : '',
    transferId: transferId || '',
    requestId: requestId || '',
    cancellationReason: cancellationReason || '',
    transactionId: transactionId || '',
    transactionDate: transactionDate || new Date(),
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

// @desc    Get team-scoped paginated notifications (strictly isolated by team; ADMIN can inspect all)
// @route   GET /api/notifications
// @access  Private (All 5 roles)
const getNotifications = async (req, res, next) => {
  try {
    await pruneExpiredReadNotifications();
    const role = req.user.role;
    const isAdmin = role === 'ADMIN';
    const isWip = WIP_ROLES.includes(role);
    const { team = 'ALL', unreadOnly = 'false', status = 'ALL', q = '', page = 1, limit = 10 } = req.query;

    const query = {};
    if (isWip) {
      query.recipientTeam = role;
    } else if (!isAdmin) {
      // FLA sees notifications intended for FLA
      query.recipientTeam = role;
    } else if (team && team !== 'ALL') {
      const normalized = TEAM_DISPLAY_TO_KEY[String(team).trim()] || String(team).trim().toUpperCase();
      if (USER_ROLES.includes(normalized) || BALANCE_OWNING_TEAMS.includes(normalized)) {
        query.recipientTeam = normalized;
      }
    }

    const unreadScopeQuery = { ...query, read: false };
    if (unreadOnly === 'true' || status === 'UNREAD') {
      query.read = false;
    } else if (status === 'READ') {
      query.read = true;
    }

    if (q && q.trim()) {
      const rx = new RegExp(q.trim(), 'i');
      query.$or = [
        { title: rx },
        { message: rx },
        { itemName: rx },
        { partNumber: rx },
        { mpn: rx },
        { barcode: rx },
        { poNumber: rx },
        { requestId: rx },
        { transactionId: rx },
        { transferId: rx },
        { supplierName: rx },
        { supplierLocation: rx },
        { destinationTeamLabel: rx },
        { cancellationReason: rx },
        { createdByTeamLabel: rx },
        { recipientTeamLabel: rx },
      ];
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
    const skip = (pageNum - 1) * limitNum;

    const [notifications, totalItems, unreadCount] = await Promise.all([
      Notification.find(query).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limitNum).lean(),
      Notification.countDocuments(query),
      Notification.countDocuments(unreadScopeQuery),
    ]);

    res.json({
      success: true,
      notifications,
      unreadCount,
      readRetentionDays: READ_NOTIFICATION_TTL_DAYS,
      pagination: {
        totalItems,
        totalPages: Math.ceil(totalItems / limitNum) || 1,
        currentPage: pageNum,
        limit: limitNum,
      },
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Mark a single notification as read (enforces strict team isolation)
// @route   PATCH /api/notifications/:id/read
// @access  Private (Owning team or ADMIN)
const markNotificationRead = async (req, res, next) => {
  try {
    await pruneExpiredReadNotifications();
    const notif = await Notification.findById(req.params.id);
    if (!notif) {
      return res.status(404).json({ success: false, message: 'Notification not found' });
    }

    const role = req.user.role;
    if (role !== 'ADMIN' && notif.recipientTeam !== role) {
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

    const unreadQuery = role === 'ADMIN' ? { read: false } : { recipientTeam: role, read: false };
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
    await pruneExpiredReadNotifications();
    const role = req.user.role;
    const filter = role === 'ADMIN' ? { read: false } : { recipientTeam: role, read: false };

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
