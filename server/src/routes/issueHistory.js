const express = require('express');
const router = express.Router();
const {
  getIssueHistory,
  getIssueHistoryById,
} = require('../controllers/issueHistoryController');
const { protect, authorize } = require('../middleware/auth');
const { USER_ROLES } = require('../config/constants');

router.get('/', protect, authorize(...USER_ROLES), getIssueHistory);
router.get('/:id', protect, authorize(...USER_ROLES), getIssueHistoryById);

module.exports = router;
