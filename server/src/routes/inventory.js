const express = require('express');
const router = express.Router();
const multer = require('multer');
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 }, // 25 MB max limit
});

const {
  getInventory,
  getPrograms,
  checkExistingPartNumber,
  getInventoryById,
  createPart,
  updatePart,
  deletePart,
  deactivatePart,
} = require('../controllers/inventoryController');

const {
  previewImport,
  executeImport,
  exportPrimaryExcel,
  exportEnhancedExcel,
  downloadSampleImportExcel,
} = require('../controllers/excelController');

const { protect, authorize } = require('../middleware/auth');
const { USER_ROLES } = require('../config/constants');

// Program list (available to all 5 roles for dropdowns and filters)
router.get('/programs', protect, authorize(...USER_ROLES), getPrograms);

// Live Part Number existence check for FLA Create Part duplicate detection (Must be before /:id)
router.get('/check-part', protect, authorize('ADMIN', 'FLA'), checkExistingPartNumber);

// Export routes (Must be before /:id) — Restricted to ADMIN and FLA
router.get('/export/excel', protect, authorize('ADMIN', 'FLA'), exportPrimaryExcel);
router.get('/export/enhanced', protect, authorize('ADMIN', 'FLA'), exportEnhancedExcel);

// Import routes (Must be before /:id) — Restricted to ADMIN and FLA
router.get('/import/sample', protect, authorize('ADMIN', 'FLA'), downloadSampleImportExcel);
router.post('/import/preview', protect, authorize('ADMIN', 'FLA'), upload.single('file'), previewImport);
router.post('/import/confirm', protect, authorize('ADMIN', 'FLA'), executeImport);

// Base inventory routes — Restricted to ADMIN and FLA
router.route('/')
  .get(protect, authorize('ADMIN', 'FLA'), getInventory)
  .post(protect, authorize('ADMIN', 'FLA'), createPart);

// Single record routes — Restricted to ADMIN and FLA (delete/deactivate ADMIN only)
router.route('/:id')
  .get(protect, authorize('ADMIN', 'FLA'), getInventoryById)
  .patch(protect, authorize('ADMIN', 'FLA'), updatePart)
  .delete(protect, authorize('ADMIN'), deletePart);

router.patch('/:id/deactivate', protect, authorize('ADMIN'), deactivatePart);

module.exports = router;
