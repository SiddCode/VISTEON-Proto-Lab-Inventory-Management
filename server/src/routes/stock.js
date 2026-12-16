const express = require('express');
const router = express.Router();
const {
  receiveStock,
  getOutwardEligibleItems,
  issueStock,
  getTransactions,
  getTransactionById,
} = require('../controllers/stockController');
const { protect, authorize } = require('../middleware/auth');

const ALL_TEAMS_AND_ADMIN = ['ADMIN', 'FLA', 'WIP_PROTO', 'WIP_VIPRA', 'WIP_WARRANTY'];

router.post('/inward', protect, authorize('ADMIN', 'FLA'), receiveStock);
router.get('/outward/items', protect, authorize(...ALL_TEAMS_AND_ADMIN), getOutwardEligibleItems);
router.post('/outward', protect, authorize(...ALL_TEAMS_AND_ADMIN), issueStock);
router.get('/transactions', protect, authorize(...ALL_TEAMS_AND_ADMIN), getTransactions);
router.get('/transactions/:id', protect, authorize(...ALL_TEAMS_AND_ADMIN), getTransactionById);

module.exports = router;
