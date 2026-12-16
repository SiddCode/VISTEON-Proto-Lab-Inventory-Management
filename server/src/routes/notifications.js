const express = require('express');
const router = express.Router();
const {
  getNotifications,
  markNotificationRead,
  markAllNotificationsRead,
} = require('../controllers/notificationController');
const { protect, authorize } = require('../middleware/auth');
const { USER_ROLES } = require('../config/constants');

router.get('/', protect, authorize(...USER_ROLES), getNotifications);
router.patch('/read-all', protect, authorize(...USER_ROLES), markAllNotificationsRead);
router.patch('/:id/read', protect, authorize(...USER_ROLES), markNotificationRead);

module.exports = router;
