const express = require('express');
const router = express.Router();
const {
  receiveStock,
  issueStock,
  getTransactions,
  getTransactionById,
} = require('../controllers/stockController');
const { protect, authorize } = require('../middleware/auth');

router.post('/inward', protect, authorize('ADMIN', 'FLA'), receiveStock);
router.post('/outward', protect, authorize('ADMIN', 'FLA'), issueStock);
router.get('/transactions', protect, authorize('ADMIN', 'FLA'), getTransactions);
router.get('/transactions/:id', protect, authorize('ADMIN', 'FLA'), getTransactionById);

module.exports = router;
