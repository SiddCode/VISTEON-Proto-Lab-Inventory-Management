const TeamStorageLocation = require('../models/TeamStorageLocation');
const { ALLOWED_RACKS_UPPER, PREDEFINED_RACKS } = require('../config/constants');

/**
 * Returns the set of active FLA rack normalized names (uppercase).
 * Respects Admin deactivations in TeamStorageLocation even for predefined rack names.
 */
const getActiveFlaRackNamesSet = async () => {
  const managedDocs = await TeamStorageLocation.find(
    { owningTeam: 'FLA' },
    'normalizedName active'
  ).lean();

  const managedMap = new Map();
  for (const doc of managedDocs) {
    if (doc.normalizedName) {
      managedMap.set(doc.normalizedName, doc.active !== false);
    }
  }

  const activeSet = new Set();
  for (const rackUpper of ALLOWED_RACKS_UPPER) {
    if (managedMap.has(rackUpper)) {
      if (managedMap.get(rackUpper)) activeSet.add(rackUpper);
    } else {
      activeSet.add(rackUpper);
    }
  }
  for (const [rackUpper, isActive] of managedMap.entries()) {
    if (isActive) activeSet.add(rackUpper);
  }
  return activeSet;
};

/**
 * Validates whether a single FLA rack name (uppercase/trimmed) is currently active.
 */
const isValidFlaRack = async (cleanRack) => {
  if (!cleanRack) return false;
  const upper = String(cleanRack).trim().toUpperCase();
  const doc = await TeamStorageLocation.findOne(
    { owningTeam: 'FLA', normalizedName: upper },
    'active'
  ).lean();
  if (doc) return doc.active !== false;
  return ALLOWED_RACKS_UPPER.includes(upper);
};

/**
 * Human-readable list of active FLA rack names for validation error messages.
 */
const getActiveFlaRackLabels = async () => {
  const activeDocs = await TeamStorageLocation.find(
    { owningTeam: 'FLA', active: true },
    'name normalizedName'
  )
    .sort({ normalizedName: 1 })
    .lean();

  if (activeDocs.length > 0) {
    return activeDocs.map((d) => d.name);
  }
  return PREDEFINED_RACKS;
};

module.exports = {
  getActiveFlaRackNamesSet,
  isValidFlaRack,
  getActiveFlaRackLabels,
};
