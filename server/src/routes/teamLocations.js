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

router.get('/', protect, authorize(...USER_ROLES), getTeamLocations);
router.post('/racks', protect, authorize(...USER_ROLES), createRack);
router.patch('/racks/:rackId', protect, authorize(...USER_ROLES), updateRack);
router.delete('/racks/:rackId', protect, authorize(...USER_ROLES), deleteRack);

router.post('/racks/:rackId/pins', protect, authorize(...USER_ROLES), addPin);
router.patch('/racks/:rackId/pins/:pinId', protect, authorize(...USER_ROLES), updatePin);
router.delete('/racks/:rackId/pins/:pinId', protect, authorize(...USER_ROLES), deletePin);

module.exports = router;
