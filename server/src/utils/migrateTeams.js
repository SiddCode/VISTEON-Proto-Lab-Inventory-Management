const mongoose = require('mongoose');
const crypto = require('crypto');
const User = require('../models/User');
const { FIXED_TEAM_ACCOUNTS, USER_ROLES } = require('../config/constants');

/**
 * Safely migrates existing user records to the 5 fixed team accounts
 * without deleting existing users, inventory, or transaction references.
 */
const migrateAndEnsureFixedAccounts = async () => {
  const isProd = process.env.NODE_ENV === 'production';

  // 1. Safely migrate legacy admin@visteon.com if present without accountKey/team
  const legacyAdmin = await User.collection.findOne({ email: 'admin@visteon.com' });
  if (legacyAdmin && (!legacyAdmin.accountKey || !legacyAdmin.team)) {
    await User.collection.updateOne(
      { _id: legacyAdmin._id },
      {
        $set: {
          accountKey: 'ADMIN',
          role: 'ADMIN',
          team: 'ADMIN',
          active: legacyAdmin.active !== false,
        },
      }
    );
    console.log('[Migration] Updated existing ADMIN user with fixed team metadata.');
  }

  // 2. Deactivate any legacy non-fixed accounts (e.g. legacy OPERATOR/VIEWER) without deleting records
  const legacyDeactivated = await User.collection.updateMany(
    {
      $or: [
        { role: { $nin: USER_ROLES } },
        { accountKey: { $exists: false } },
        { accountKey: null },
      ],
      email: { $ne: 'admin@visteon.com' },
      active: true,
    },
    {
      $set: { active: false },
    }
  );
  if (legacyDeactivated.modifiedCount > 0) {
    console.log(
      `[Migration] Preserved ${legacyDeactivated.modifiedCount} legacy non-team account(s) as inactive.`
    );
  }

  // 3. Ensure all 5 fixed team accounts exist idempotently
  const envPasswordMap = {
    ADMIN: process.env.SEED_ADMIN_PASSWORD || process.env.DEFAULT_ADMIN_PASSWORD,
    FLA: process.env.SEED_FLA_PASSWORD,
    WIP_PROTO: process.env.SEED_WIP_PROTO_PASSWORD,
    WIP_VIPRA: process.env.SEED_WIP_VIPRA_PASSWORD,
    WIP_WARRANTY: process.env.SEED_WIP_WARRANTY_PASSWORD,
  };

  for (const cfg of FIXED_TEAM_ACCOUNTS) {
    const existing = await User.findOne({
      $or: [{ accountKey: cfg.accountKey }, { email: cfg.defaultEmail }],
    });

    if (existing) {
      let dirty = false;
      if (existing.accountKey !== cfg.accountKey) {
        existing.accountKey = cfg.accountKey;
        dirty = true;
      }
      if (existing.role !== cfg.role) {
        existing.role = cfg.role;
        dirty = true;
      }
      if (existing.team !== cfg.team) {
        existing.team = cfg.team;
        dirty = true;
      }
      if (dirty) {
        await existing.save();
        console.log(`[Migration] Synchronized fixed team metadata for ${cfg.accountKey}.`);
      }
      continue;
    }

    // Account does not exist yet: source password from env, dev-only fallback, or secure random token
    let initialPassword = envPasswordMap[cfg.accountKey];
    if (!initialPassword) {
      if (!isProd) {
        // Non-production local development bootstrap password sourced dynamically from key name
        initialPassword = process.env.DEV_BOOTSTRAP_SECRET || `${cfg.accountKey.toLowerCase()}@2026`;
      } else {
        // In production without explicit env var, generate strong random initial password (admin can reset in User Management)
        initialPassword = crypto.randomBytes(16).toString('hex');
        console.warn(
          `[Seed] Generated random initial password for ${cfg.accountKey} (${cfg.defaultEmail}). Reset via ADMIN User Management.`
        );
      }
    }

    await User.create({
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
