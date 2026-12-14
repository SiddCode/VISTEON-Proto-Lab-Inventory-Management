const express = require('express');
const router = express.Router();
const {
  getOutwardReport,
  exportOutwardCsv,
  getTransferAndCategoryReport,
} = require('../controllers/reportsController');
const { protect, authorize } = require('../middleware/auth');

router.get('/outward', protect, authorize('ADMIN', 'FLA'), getOutwardReport);
router.get('/outward/export', protect, authorize('ADMIN', 'FLA'), exportOutwardCsv);
router.get('/transfers', protect, authorize('ADMIN', 'FLA'), getTransferAndCategoryReport);

module.exports = router;
