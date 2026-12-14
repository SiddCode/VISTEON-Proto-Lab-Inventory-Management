const express = require('express');
const router = express.Router();
const multer = require('multer');
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB safety limit for Excel/CSV request uploads
});
const {
  createRequest,
  createBulkRequest,
  getRequests,
  getRequestById,
  acceptRequest,
  decideRequestItem,
  rejectRequest,
  issueRequestComponents,
  cancelRequest,
} = require('../controllers/requestController');
const {
  downloadSampleRequestTemplate,
  previewBulkRequestUpload,
  confirmBulkRequestUpload,
  downloadValidationReport,
} = require('../controllers/requestUploadController');
const { protect, authorize } = require('../middleware/auth');
const { USER_ROLES, WIP_ROLES } = require('../config/constants');

// Excel / CSV Bulk Request Upload Routes (must precede /:id)
router.get('/upload/sample', protect, authorize(...USER_ROLES), downloadSampleRequestTemplate);
router.post('/upload/preview', protect, authorize(...WIP_ROLES), upload.single('file'), previewBulkRequestUpload);
router.post('/upload/confirm', protect, authorize(...WIP_ROLES), confirmBulkRequestUpload);
router.post('/upload/report', protect, authorize(...USER_ROLES), downloadValidationReport);

router
  .route('/')
  .get(protect, authorize(...USER_ROLES), getRequests)
  .post(protect, authorize(...WIP_ROLES), createRequest);

router.post('/bulk', protect, authorize(...WIP_ROLES), createBulkRequest);

router.get('/:id', protect, authorize(...USER_ROLES), getRequestById);
router.patch('/:id/accept', protect, authorize('ADMIN', 'FLA'), acceptRequest);
router.patch('/:id/items/:itemId/decision', protect, authorize('ADMIN', 'FLA'), decideRequestItem);
router.patch('/:id/reject', protect, authorize('ADMIN', 'FLA'), rejectRequest);
router.post('/:id/issue', protect, authorize('ADMIN', 'FLA'), issueRequestComponents);
router.patch('/:id/cancel', protect, authorize('ADMIN', ...WIP_ROLES), cancelRequest);

module.exports = router;
