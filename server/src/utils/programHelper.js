const {
  DEFAULT_PROGRAM,
  CUSTOM_PROGRAM_OPTION,
  PREDEFINED_PROGRAMS,
  WIP_ROLES,
  INVENTORY_TEAMS,
  BALANCE_OWNING_TEAMS,
  ALLOWED_OUTWARD_DESTINATIONS,
  TEAM_DISPLAY_TO_KEY,
  ROLE_TO_TEAM,
} = require('../config/constants');

/**
 * Merges predefined programs with persisted custom programs without duplicates,
 * keeping reserved sentinel values ('Not Assigned', 'Custom') out of the OEM list.
 */
const mergeKnownPrograms = (...lists) => {
  const seen = new Set();
  const merged = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const clean = String(raw || '').trim();
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (lower === DEFAULT_PROGRAM.toLowerCase() || lower === CUSTOM_PROGRAM_OPTION.toLowerCase()) {
        continue;
      }
      if (!seen.has(lower)) {
        seen.add(lower);
        merged.push(clean);
      }
    }
  }
  return merged;
};

/**
 * Validates & normalizes Program selection, including default 'Not Assigned',
 * saved custom programs, and new custom program creation with duplicate prevention.
 */
const resolveProgramSelection = ({ program, customProgram, existingPrograms = PREDEFINED_PROGRAMS }) => {
  const known = mergeKnownPrograms(PREDEFINED_PROGRAMS, existingPrograms);
  const rawProg = program !== undefined && program !== null ? String(program).trim() : '';
  const rawCustom = customProgram !== undefined && customProgram !== null ? String(customProgram).trim() : '';

  // Empty or explicit 'Not Assigned' defaults cleanly
  if (!rawProg || rawProg.toLowerCase() === DEFAULT_PROGRAM.toLowerCase()) {
    return { program: DEFAULT_PROGRAM, isNewCustom: false };
  }

  // User explicitly selected 'Custom' in dropdown
  if (rawProg.toLowerCase() === CUSTOM_PROGRAM_OPTION.toLowerCase()) {
    if (!rawCustom) {
      const err = new Error('Please enter a custom Program name.');
      err.statusCode = 400;
      throw err;
    }
    if (
      rawCustom.toLowerCase() === DEFAULT_PROGRAM.toLowerCase() ||
      rawCustom.toLowerCase() === CUSTOM_PROGRAM_OPTION.toLowerCase()
    ) {
      const err = new Error(`Program name '${rawCustom}' is reserved.`);
      err.statusCode = 400;
      throw err;
    }
    const dup = known.find((p) => p.toLowerCase() === rawCustom.toLowerCase());
    if (dup) {
      const err = new Error(`Program '${dup}' already exists. Please select it from the dropdown.`);
      err.statusCode = 409;
      throw err;
    }
    return { program: rawCustom, isNewCustom: true };
  }

  // Exact or case-insensitive match to an existing predefined/saved program
  const matched = known.find((p) => p.toLowerCase() === rawProg.toLowerCase());
  if (matched) {
    return { program: matched, isNewCustom: false };
  }

  // Allow brand-new program supplied directly if explicitly marked or unrecognized?
  // For dropdowns & bulk imports: allow explicit customProgram flag OR reject arbitrary typos unless custom
  if (rawCustom && rawCustom.toLowerCase() === rawProg.toLowerCase()) {
    return { program: rawProg, isNewCustom: true };
  }

  const err = new Error(
    `Program '${rawProg}' is not registered. Choose '${DEFAULT_PROGRAM}', an existing program, or select '${CUSTOM_PROGRAM_OPTION}' to add it.`
  );
  err.statusCode = 400;
  throw err;
};

/**
 * Validates and resolves a WIP Destination team name ('WIP PROTO' / 'WIP VIPRA' / 'WIP WARRANTY')
 * strictly via canonical constants (never trusting an arbitrary frontend team/user ObjectId).
 */
const resolveWipDestination = (rawDestination, { required = true } = {}) => {
  const cleaned = rawDestination ? String(rawDestination).trim().replace(/\s+/g, ' ').toUpperCase() : '';
  if (!cleaned) {
    if (required) {
      const err = new Error('Destination team is required (WIP PROTO, WIP VIPRA, or WIP WARRANTY).');
      err.statusCode = 400;
      throw err;
    }
    return { destinationTeam: '', destinationTeamLabel: '' };
  }

  const mappedKey = TEAM_DISPLAY_TO_KEY[cleaned] || TEAM_DISPLAY_TO_KEY[cleaned.replace(/\s+/g, '_')];
  if (!mappedKey || !WIP_ROLES.includes(mappedKey)) {
    const err = new Error(
      `Invalid Destination '${rawDestination}'. Allowed options: WIP PROTO, WIP VIPRA, WIP WARRANTY.`
    );
    err.statusCode = 400;
    throw err;
  }

  return {
    destinationTeam: mappedKey,
    destinationTeamLabel: ROLE_TO_TEAM[mappedKey],
  };
};

const resolveOutwardDestination = (rawDestination, excludedSourceTeam = '') => {
  const cleaned = rawDestination ? String(rawDestination).trim().replace(/\s+/g, ' ').toUpperCase() : '';
  const allowedTeams =
    ALLOWED_OUTWARD_DESTINATIONS[excludedSourceTeam] ||
    INVENTORY_TEAMS.filter((t) => t !== excludedSourceTeam);
  const allowedLabels = allowedTeams.map((t) => ROLE_TO_TEAM[t] || t);

  if (!cleaned) {
    const err = new Error(`Destination is required (${allowedLabels.join(', ')}).`);
    err.statusCode = 400;
    throw err;
  }

  const mappedKey = TEAM_DISPLAY_TO_KEY[cleaned] || TEAM_DISPLAY_TO_KEY[cleaned.replace(/\s+/g, '_')];
  if (!mappedKey || !BALANCE_OWNING_TEAMS.includes(mappedKey)) {
    const err = new Error(
      `Invalid Destination '${rawDestination}'. Allowed options: ${allowedLabels.join(', ')}.`
    );
    err.statusCode = 400;
    throw err;
  }

  if (mappedKey === excludedSourceTeam) {
    const err = new Error(
      `Destination cannot be your own team (${ROLE_TO_TEAM[excludedSourceTeam] || excludedSourceTeam}). Choose one of: ${allowedLabels.join(', ')}.`
    );
    err.statusCode = 400;
    throw err;
  }

  if (!allowedTeams.includes(mappedKey)) {
    const err = new Error(
      `Destination '${ROLE_TO_TEAM[mappedKey] || rawDestination}' is not permitted for ${ROLE_TO_TEAM[excludedSourceTeam] || excludedSourceTeam}. Allowed options: ${allowedLabels.join(', ')}.`
    );
    err.statusCode = 400;
    throw err;
  }

  return {
    destinationTeam: mappedKey,
    destinationTeamLabel: ROLE_TO_TEAM[mappedKey] || mappedKey,
  };
};

/**
 * Resolves an inward timestamp cleanly:
 * - Date-only inputs ("YYYY-MM-DD") from HTML <input type="date"> never collapse to 00:00:00Z.
 *   If matching today's UTC/local calendar date, uses exact current server timestamp;
 *   if a historical date, combines that calendar date with the current UTC time-of-day.
 */
const resolveInwardTimestamp = (rawDate) => {
  const now = new Date();
  if (!rawDate) return now;
  const str = String(rawDate).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const todayUtc = now.toISOString().split('T')[0];
    const todayLocal = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (str === todayUtc || str === todayLocal) {
      return now;
    }
    const [y, m, d] = str.split('-').map(Number);
    return new Date(
      Date.UTC(y, m - 1, d, now.getUTCHours(), now.getUTCMinutes(), now.getUTCSeconds(), now.getUTCMilliseconds())
    );
  }
  const parsed = new Date(rawDate);
  return Number.isNaN(parsed.getTime()) ? now : parsed;
};

module.exports = {
  mergeKnownPrograms,
  resolveProgramSelection,
  resolveWipDestination,
  resolveOutwardDestination,
  resolveInwardTimestamp,
};
