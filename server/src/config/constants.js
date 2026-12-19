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
  FG_STORE: 'FG Store',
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

const FG_STORE_KEY = 'FG_STORE';
const FG_STORE_LABEL = 'FG Store';

const BALANCE_OWNING_TEAMS = [...INVENTORY_TEAMS, FG_STORE_KEY];

const PROTO_RACKS = [
  { name: 'Proto E Rack', bins: ['BIN-01', 'BIN-02', 'BIN-03', 'E-01', 'E-02'] },
  { name: 'Proto F Rack', bins: ['BIN-01', 'BIN-02', 'BIN-03', 'F-01', 'F-02'] },
  { name: 'Proto G Rack', bins: ['BIN-01', 'BIN-02', 'BIN-03', 'G-01', 'G-02'] },
  { name: 'Proto H Rack', bins: ['BIN-01', 'BIN-02', 'BIN-03', 'H-01', 'H-02'] },
  { name: 'Proto I Rack', bins: ['BIN-01', 'BIN-02', 'BIN-03', 'I-01', 'I-02'] },
  { name: 'Proto J Rack', bins: ['BIN-01', 'BIN-02', 'BIN-03', 'J-01', 'J-02'] },
];

const INVENTORY_TEAM_LABELS = {
  FLA: 'FLA Central Inventory',
  WIP_PROTO: 'WIP PROTO Inventory',
  WIP_VIPRA: 'WIP VIPRA Inventory',
  WIP_WARRANTY: 'WIP WARRANTY Inventory',
  FG_STORE: 'FG Store',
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
  'FG STORE': 'FG_STORE',
  'FG STORE INVENTORY': 'FG_STORE',
  FG_STORE: 'FG_STORE',
};

const ALLOWED_OUTWARD_DESTINATIONS = {
  FLA: ['WIP_PROTO', 'WIP_VIPRA', 'WIP_WARRANTY'],
  WIP_PROTO: [FG_STORE_KEY, 'WIP_VIPRA'],
  WIP_VIPRA: [FG_STORE_KEY, 'WIP_PROTO', 'WIP_WARRANTY'],
  WIP_WARRANTY: [FG_STORE_KEY, 'WIP_PROTO', 'WIP_VIPRA'],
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
  FG_STORE_KEY,
  FG_STORE_LABEL,
  BALANCE_OWNING_TEAMS,
  PROTO_RACKS,
  INVENTORY_TEAM_LABELS,
  TEAM_DISPLAY_TO_KEY,
  ALLOWED_OUTWARD_DESTINATIONS,
  REQUEST_STATUSES,
  TRANSACTION_TYPES,
  TRACKING_MODES,
  READ_NOTIFICATION_TTL_DAYS,
  READ_NOTIFICATION_TTL_SECONDS,
  READ_NOTIFICATION_TTL_MS,
};
