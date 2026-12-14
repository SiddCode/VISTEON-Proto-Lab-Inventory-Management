const express = require('express');
const router = express.Router();
const { checkAvailability } = require('../controllers/availabilityController');
const { protect, authorize } = require('../middleware/auth');
const { USER_ROLES } = require('../config/constants');

router.get('/', protect, authorize(...USER_ROLES), checkAvailability);

module.exports = router;
