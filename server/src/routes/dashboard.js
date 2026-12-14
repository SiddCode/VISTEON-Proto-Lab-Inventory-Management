const express = require('express');
const router = express.Router();
const {
  getDashboardSummary,
  getRecentTransactions,
} = require('../controllers/dashboardController');
const { protect, authorize } = require('../middleware/auth');
const { USER_ROLES } = require('../config/constants');

router.get('/summary', protect, authorize(...USER_ROLES), getDashboardSummary);
router.get('/recent-transactions', protect, authorize('ADMIN', 'FLA'), getRecentTransactions);

module.exports = router;
