const DEFAULT_PROGRAM = 'Not Assigned';
const CUSTOM_PROGRAM_OPTION = 'Custom';

const PREDEFINED_PROGRAMS = [
  'Renault Nissan',
  'Mahindra',
  'Skoda',
  'Tata',
  'TVS',
  'Royal Enfield',
  'Honda',
  'Maruti Suzuki',
  'PSA'
];

const EXISTING_FLA_RACKS = ['Rack A', 'Rack B', 'Rack C', 'Rack D'];
const FIXED_ADDITIONAL_FLA_RACKS = ['FG-K Rack', 'FG-L Rack', 'FG-M Rack'];
const PREDEFINED_RACKS = [...EXISTING_FLA_RACKS, ...FIXED_ADDITIONAL_FLA_RACKS];
const ALLOWED_RACKS_UPPER = PREDEFINED_RACKS.map((r) => r.toUpperCase());

const USER_ROLES = ['ADMIN', 'FLA', 'WIP_PROTO', 'WIP_VIPRA', 'WIP_WARRANTY'];

const TEAM_NAMES = ['ADMIN', 'FLA', 'WIP PROTO', 'WIP VIPRA', 'WIP WARRANTY'];

const WIP_ROLES = ['WIP_PROTO', 'WIP_VIPRA', 'WIP_WARRANTY'];

const WIP_TEAMS = ['WIP PROTO', 'WIP VIPRA', 'WIP WARRANTY'];

const ROLE_TO_TEAM = {
  ADMIN: 'ADMIN',
  FLA: 'FLA',
  WIP_PROTO: 'WIP PROTO',
  WIP_VIPRA: 'WIP VIPRA',
  WIP_WARRANTY: 'WIP WARRANTY',
};

const FIXED_TEAM_ACCOUNTS = [
  {
    accountKey: 'ADMIN',
    role: 'ADMIN',
    team: 'ADMIN',
    defaultName: 'Visteon System Administrator',
    defaultEmail: 'admin@visteon.com',
  },
  {
    accountKey: 'FLA',
    role: 'FLA',
    team: 'FLA',
    defaultName: 'FLA Inventory Receiving Team',
    defaultEmail: 'fla@visteon.com',
  },
  {
    accountKey: 'WIP_PROTO',
    role: 'WIP_PROTO',
    team: 'WIP PROTO',
    defaultName: 'WIP PROTO Team',
    defaultEmail: 'wip.proto@visteon.com',
  },
  {
    accountKey: 'WIP_VIPRA',
    role: 'WIP_VIPRA',
    team: 'WIP VIPRA',
    defaultName: 'WIP VIPRA Team',
    defaultEmail: 'wip.vipra@visteon.com',
  },
  {
    accountKey: 'WIP_WARRANTY',
    role: 'WIP_WARRANTY',
    team: 'WIP WARRANTY',
    defaultName: 'WIP WARRANTY Team',
    defaultEmail: 'wip.warranty@visteon.com',
  },
];

const INVENTORY_TEAMS = ['FLA', 'WIP_PROTO', 'WIP_VIPRA', 'WIP_WARRANTY'];

const INVENTORY_TEAM_LABELS = {
  FLA: 'FLA Central Inventory',
  WIP_PROTO: 'WIP PROTO Inventory',
  WIP_VIPRA: 'WIP VIPRA Inventory',
  WIP_WARRANTY: 'WIP WARRANTY Inventory',
};

const TEAM_DISPLAY_TO_KEY = {
  ADMIN: 'ADMIN',
  FLA: 'FLA',
  'WIP PROTO': 'WIP_PROTO',
  WIP_PROTO: 'WIP_PROTO',
  'WIP VIPRA': 'WIP_VIPRA',
  WIP_VIPRA: 'WIP_VIPRA',
  'WIP WARRANTY': 'WIP_WARRANTY',
  WIP_WARRANTY: 'WIP_WARRANTY',
};

const REQUEST_STATUSES = {
  PENDING: 'PENDING',
  ACCEPTED: 'ACCEPTED',
  REJECTED: 'REJECTED',
  PARTIALLY_ISSUED: 'PARTIALLY_ISSUED',
  ISSUED: 'ISSUED',
  CANCELLED: 'CANCELLED',
};

const TRANSACTION_TYPES = {
  INWARD: 'INWARD',
  OUTWARD: 'OUTWARD',
  TRANSFER_IN: 'TRANSFER_IN',
  TEAM_RETURN: 'TEAM_RETURN',
};

const TRACKING_MODES = {
  QUANTITY: 'QUANTITY',
  SERIALIZED: 'SERIALIZED',
};

const READ_NOTIFICATION_TTL_DAYS = 7;
const READ_NOTIFICATION_TTL_SECONDS = READ_NOTIFICATION_TTL_DAYS * 24 * 60 * 60;
const READ_NOTIFICATION_TTL_MS = READ_NOTIFICATION_TTL_SECONDS * 1000;

module.exports = {
  DEFAULT_PROGRAM,
  CUSTOM_PROGRAM_OPTION,
  PREDEFINED_PROGRAMS,
  EXISTING_FLA_RACKS,
  FIXED_ADDITIONAL_FLA_RACKS,
  PREDEFINED_RACKS,
  ALLOWED_RACKS_UPPER,
  USER_ROLES,
  TEAM_NAMES,
  WIP_ROLES,
  WIP_TEAMS,
  ROLE_TO_TEAM,
  FIXED_TEAM_ACCOUNTS,
  INVENTORY_TEAMS,
  INVENTORY_TEAM_LABELS,
  TEAM_DISPLAY_TO_KEY,
  REQUEST_STATUSES,
  TRANSACTION_TYPES,
  TRACKING_MODES,
  READ_NOTIFICATION_TTL_DAYS,
  READ_NOTIFICATION_TTL_SECONDS,
  READ_NOTIFICATION_TTL_MS,
};
