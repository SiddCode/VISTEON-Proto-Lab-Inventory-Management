// Shared constants and helpers for FLA Inward Create & Edit forms

export const DEFAULT_PROGRAM = 'Not Assigned';
export const CUSTOM_PROGRAM_OPTION = 'Custom';
export const CUSTOM_BIN_OPTION = '__CUSTOM_BIN__';

export const FALLBACK_PROGRAMS = [
  'Renault Nissan',
  'Mahindra',
  'Skoda',
  'Tata',
  'TVS',
  'Royal Enfield',
  'Honda',
  'Maruti Suzuki',
  'PSA',
];

export const DESTINATION_TEAMS = ['WIP PROTO', 'WIP VIPRA', 'WIP WARRANTY'];

export const TEAM_KEY_TO_DISPLAY = {
  WIP_PROTO: 'WIP PROTO',
  WIP_VIPRA: 'WIP VIPRA',
  WIP_WARRANTY: 'WIP WARRANTY',
};

export const EXISTING_FLA_RACKS = ['Rack A', 'Rack B', 'Rack C', 'Rack D'];
export const FIXED_ADDITIONAL_FLA_RACKS = ['FG-K Rack', 'FG-L Rack', 'FG-M Rack'];
export const PREDEFINED_FLA_RACKS = [...EXISTING_FLA_RACKS, ...FIXED_ADDITIONAL_FLA_RACKS];

export const DEFAULT_FLA_RACK_BINS = {
  'RACK A': ['BIN-01', 'BIN-02', 'BIN-03', 'BIN-10', 'A-01', 'A-02'],
  'RACK B': ['BIN-01', 'BIN-02', 'BIN-03', 'B-01', 'B-02'],
  'RACK C': ['BIN-01', 'BIN-02', 'BIN-03', 'C-01', 'C-02'],
  'RACK D': ['BIN-01', 'BIN-02', 'BIN-03', 'D-01', 'D-02'],
  'FG-K RACK': ['BIN-01', 'BIN-02', 'BIN-03', 'FGK-01', 'FGK-02'],
  'FG-L RACK': ['BIN-01', 'BIN-02', 'BIN-03', 'FGL-01', 'FGL-02'],
  'FG-M RACK': ['BIN-01', 'BIN-02', 'BIN-03', 'FGM-01', 'FGM-02'],
};

const toDisplayRackName = (val) => {
  const clean = String(val || '').trim();
  if (!clean) return '';
  const match = PREDEFINED_FLA_RACKS.find((r) => r.toUpperCase() === clean.toUpperCase());
  return match || clean;
};

/**
 * Builds active FLA Rack options for dropdowns.
 * - When apiRacks is loaded (Array), uses the active configured FLA racks from the backend
 *   (so Admin-created racks appear immediately and Admin-deactivated racks are excluded).
 * - When apiRacks is null (initial pre-fetch or network fallback), falls back to PREDEFINED_FLA_RACKS.
 * - Always preserves currentRack on Edit/Receive so historical records stay intact.
 */
export const buildFlaRackOptions = (apiRacks = null, currentRack = '') => {
  const seen = new Set();
  const options = [];

  const addOption = (label) => {
    const clean = toDisplayRackName(label);
    if (!clean) return;
    const upper = clean.toUpperCase();
    if (!seen.has(upper)) {
      seen.add(upper);
      options.push({ value: clean, label: clean });
    }
  };

  if (Array.isArray(apiRacks)) {
    for (const r of apiRacks) {
      if (r?.active !== false && r?.name) {
        addOption(r.name);
      }
    }
  } else {
    for (const fixedRack of PREDEFINED_FLA_RACKS) {
      addOption(fixedRack);
    }
  }

  // Preserve any historical value on an existing record (even if later deactivated)
  if (currentRack) {
    addOption(currentRack);
  }

  return options;
};

/**
 * Returns active Bin options filtered strictly for the selected FLA Rack.
 * Falls back to rack-specific defaults when a rack has no custom pins saved yet.
 */
export const getBinsForFlaRack = (selectedRack, apiRacks = [], currentBin = '') => {
  const cleanRack = String(selectedRack || '').trim().toUpperCase();
  if (!cleanRack) return [];

  const safeApiRacks = Array.isArray(apiRacks) ? apiRacks : [];
  const matchedApiRack = safeApiRacks.find(
    (r) => String(r?.normalizedName || r?.name || '').trim().toUpperCase() === cleanRack
  );

  const apiBins = matchedApiRack
    ? (matchedApiRack.pins || [])
        .filter((p) => p?.active !== false && p?.code)
        .map((p) => String(p.code).trim().toUpperCase())
    : [];

  const baseBins = apiBins.length > 0 ? apiBins : DEFAULT_FLA_RACK_BINS[cleanRack] || ['BIN-01', 'BIN-02', 'BIN-03'];

  const seen = new Set();
  const result = [];
  const pushBin = (b) => {
    const upper = String(b || '').trim().toUpperCase();
    if (upper && !seen.has(upper)) {
      seen.add(upper);
      result.push(upper);
    }
  };

  baseBins.forEach(pushBin);
  if (currentBin) {
    pushBin(currentBin);
  }

  return result;
};
