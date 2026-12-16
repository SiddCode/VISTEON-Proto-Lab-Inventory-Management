const express = require('express');
const router = express.Router();
const {
  getTeamInventory,
  getIncomingAssignedItems,
  getConsolidatedInventory,
  getTeamTransfers,
  returnToFla,
  assignTeamLocation,
  blockManualAdjustment,
} = require('../controllers/teamInventoryController');
const { protect, authorize } = require('../middleware/auth');
const { USER_ROLES, WIP_ROLES } = require('../config/constants');

router.get('/', protect, authorize(...USER_ROLES), getTeamInventory);
router.get('/incoming', protect, authorize(...USER_ROLES), getIncomingAssignedItems);
router.get('/consolidated', protect, authorize('ADMIN', 'FLA'), getConsolidatedInventory);
router.get('/transfers', protect, authorize(...USER_ROLES), getTeamTransfers);
router.post('/return', protect, authorize(...WIP_ROLES), returnToFla);
router.patch('/:id/assign-location', protect, authorize(...USER_ROLES), assignTeamLocation);

// Explicitly prohibit manual tampering
router.patch('/:id', protect, blockManualAdjustment);
router.put('/:id', protect, blockManualAdjustment);
router.delete('/:id', protect, blockManualAdjustment);

module.exports = router;
