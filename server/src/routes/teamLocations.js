const express = require('express');
const router = express.Router();
const {
  getTeamLocations,
  createRack,
  updateRack,
  deleteRack,
  addPin,
  updatePin,
  deletePin,
} = require('../controllers/teamLocationController');
const { protect, authorize } = require('../middleware/auth');
const { USER_ROLES } = require('../config/constants');

// Strict Role Enforcement:
// - GET /: All 5 authenticated accounts (controller scopes non-ADMIN strictly to active racks of own team)
// - POST/PATCH/DELETE: ADMIN ONLY (enforce at route middleware and controller)
router.get('/', protect, authorize(...USER_ROLES), getTeamLocations);
router.post('/racks', protect, authorize('ADMIN'), createRack);
router.patch('/racks/:rackId', protect, authorize('ADMIN'), updateRack);
router.delete('/racks/:rackId', protect, authorize('ADMIN'), deleteRack);

router.post('/racks/:rackId/pins', protect, authorize('ADMIN'), addPin);
router.patch('/racks/:rackId/pins/:pinId', protect, authorize('ADMIN'), updatePin);
router.delete('/racks/:rackId/pins/:pinId', protect, authorize('ADMIN'), deletePin);

module.exports = router;
