const settingsRepository = require('../repositories/settingsRepository');
const userRepository = require('../repositories/userRepository');
const inventoryRepository = require('../repositories/inventoryRepository');
const stockTransactionRepository = require('../repositories/stockTransactionRepository');
const { PREDEFINED_PROGRAMS } = require('../config/constants');

// @desc    Get system settings
// @route   GET /api/settings
// @access  Private
const getSettings = async (req, res, next) => {
  try {
    const settings = await settingsRepository.createOrGetSettings({
      companyName: 'VISTEON',
      allowedPrograms: PREDEFINED_PROGRAMS,
      defaultBoxPrefix: 'BOX-',
      lowStockThreshold: 10,
    });

    const [userCount, inventoryCount, txnCount] = await Promise.all([
      userRepository.countActiveUsers(),
      inventoryRepository.countActiveRecords(),
      stockTransactionRepository.countAllTransactions(),
    ]);

    res.json({
      success: true,
      settings,
      systemStats: {
        activeUsers: userCount,
        totalInventoryRecords: inventoryCount,
        totalTransactions: txnCount,
        nodeVersion: process.version,
        uptimeSeconds: Math.floor(process.uptime()),
      },
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Update system settings
// @route   PATCH /api/settings
// @access  Private/Admin
const updateSettings = async (req, res, next) => {
  try {
    const { companyName, companyLogo, defaultBoxPrefix, lowStockThreshold, allowedPrograms } = req.body || {};

    const updates = {};
    if (companyName) updates.companyName = String(companyName).trim();
    if (companyLogo !== undefined) updates.companyLogo = companyLogo;
    if (defaultBoxPrefix) updates.defaultBoxPrefix = String(defaultBoxPrefix).trim().toUpperCase();
    if (lowStockThreshold !== undefined) updates.lowStockThreshold = Number(lowStockThreshold);
    if (allowedPrograms && Array.isArray(allowedPrograms)) {
      updates.allowedPrograms = allowedPrograms;
    }

    const settings = await settingsRepository.updateSettings(updates);

    res.json({
      success: true,
      message: 'Settings updated successfully',
      settings,
    });
  } catch (err) {
    next(err);
  }
};

module.exports = {
  getSettings,
  updateSettings,
};
