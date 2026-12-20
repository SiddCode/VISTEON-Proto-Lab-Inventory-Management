const crypto = require('crypto');
const userRepository = require('../repositories/userRepository');
const { FIXED_TEAM_ACCOUNTS, USER_ROLES } = require('../config/constants');

/**
 * Safely migrates existing user records to the 5 fixed team accounts in SQL Server
 * without deleting existing users, inventory, or transaction references.
 */
const migrateAndEnsureFixedAccounts = async () => {
  const isProd = process.env.NODE_ENV === 'production';

  // 1. Safely deactivate any legacy non-fixed accounts without deleting audit records
  const deactivatedCount = await userRepository.deactivateLegacyNonFixedUsers(USER_ROLES);
  if (deactivatedCount > 0) {
    console.log(
      `[Migration] Preserved ${deactivatedCount} legacy non-team account(s) as inactive.`
    );
  }

  // 2. Ensure all 5 fixed team accounts exist idempotently
  const envPasswordMap = {
    ADMIN: process.env.SEED_ADMIN_PASSWORD || process.env.DEFAULT_ADMIN_PASSWORD,
    FLA: process.env.SEED_FLA_PASSWORD,
    WIP_PROTO: process.env.SEED_WIP_PROTO_PASSWORD,
    WIP_VIPRA: process.env.SEED_WIP_VIPRA_PASSWORD,
    WIP_WARRANTY: process.env.SEED_WIP_WARRANTY_PASSWORD,
  };

  for (const cfg of FIXED_TEAM_ACCOUNTS) {
    const existing = await userRepository.findByAccountKeyOrEmail(cfg.accountKey, cfg.defaultEmail, {
      includePassword: false,
    });

    if (existing) {
      const needsSync =
        existing.accountKey !== cfg.accountKey ||
        existing.role !== cfg.role ||
        existing.team !== cfg.team;

      if (needsSync) {
        await userRepository.updateUser(existing._id, {
          accountKey: cfg.accountKey,
          role: cfg.role,
          team: cfg.team,
        });
        console.log(`[Migration] Synchronized fixed team metadata for ${cfg.accountKey}.`);
      }
      continue;
    }

    // Account does not exist yet: source password from env, dev-only default, or secure random token
    let initialPassword = envPasswordMap[cfg.accountKey];
    if (!initialPassword) {
      if (!isProd) {
        initialPassword = process.env.DEV_BOOTSTRAP_SECRET || `${cfg.accountKey.toLowerCase()}@2026`;
      } else {
        initialPassword = crypto.randomBytes(16).toString('hex');
        console.warn(
          `[Seed] Generated random initial password for ${cfg.accountKey} (${cfg.defaultEmail}). Reset via ADMIN User Management.`
        );
      }
    }

    await userRepository.createUser({
      accountKey: cfg.accountKey,
      name: cfg.defaultName,
      email: cfg.defaultEmail,
      password: initialPassword,
      role: cfg.role,
      team: cfg.team,
      active: true,
    });
    console.log(`[Seed] Created fixed team account: ${cfg.accountKey} (${cfg.defaultEmail})`);
  }
};

module.exports = migrateAndEnsureFixedAccounts;
