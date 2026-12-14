const express = require('express');
const router = express.Router();
const {
  getUsers,
  createUserBlocked,
  updateFixedUser,
} = require('../controllers/userController');
const { protect, authorize } = require('../middleware/auth');

router
  .route('/')
  .get(protect, authorize('ADMIN'), getUsers)
  .post(protect, authorize('ADMIN'), createUserBlocked);

router.patch('/:id', protect, authorize('ADMIN'), updateFixedUser);

module.exports = router;
