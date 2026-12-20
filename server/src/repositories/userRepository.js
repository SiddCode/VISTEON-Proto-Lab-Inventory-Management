const bcrypt = require('bcryptjs');
const { sql, newUuid, isValidUuid, executeQuery } = require('../config/db');
const { ROLE_TO_TEAM } = require('../config/constants');
const { mapUser } = require('./mappers');

const BASE_USER_COLS = `
  id, account_key, name, email, password_hash, role, team, team_key, active, created_at, updated_at
`;

const findByEmail = async (email, { includePassword = false } = {}, tx = null) => {
  const cleanEmail = String(email || '').toLowerCase().trim();
  if (!cleanEmail) return null;
  const res = await executeQuery(
    `SELECT TOP 1 ${BASE_USER_COLS} FROM dbo.Users WHERE LOWER(email) = @email`,
    { email: { type: sql.NVarChar(255), value: cleanEmail } },
    tx
  );
  return mapUser(res.recordset[0], { includePassword });
};

const findById = async (id, { includePassword = false } = {}, tx = null) => {
  if (!isValidUuid(String(id || ''))) return null;
  const res = await executeQuery(
    `SELECT TOP 1 ${BASE_USER_COLS} FROM dbo.Users WHERE id = @id`,
    { id: { type: sql.UniqueIdentifier, value: String(id).trim() } },
    tx
  );
  return mapUser(res.recordset[0], { includePassword });
};

const findByAccountKeyOrEmail = async (accountKey, email, { includePassword = false } = {}, tx = null) => {
  const res = await executeQuery(
    `SELECT TOP 1 ${BASE_USER_COLS} FROM dbo.Users WHERE account_key = @accountKey OR LOWER(email) = @email`,
    {
      accountKey: { type: sql.NVarChar(32), value: accountKey },
      email: { type: sql.NVarChar(255), value: String(email || '').toLowerCase().trim() },
    },
    tx
  );
  return mapUser(res.recordset[0], { includePassword });
};

const findFixedUsers = async (roles = []) => {
  if (!roles.length) return [];
  const params = {};
  const placeholders = roles.map((r, idx) => {
    const key = `r${idx}`;
    params[key] = { type: sql.NVarChar(32), value: r };
    return `@${key}`;
  });
  const res = await executeQuery(
    `SELECT id, account_key, name, email, role, team, team_key, active, created_at, updated_at
     FROM dbo.Users
     WHERE role IN (${placeholders.join(',')}) AND account_key IN (${placeholders.join(',')})
     ORDER BY created_at ASC`,
    params
  );
  return res.recordset.map((r) => mapUser(r, { includePassword: false }));
};

const countActiveUsers = async () => {
  const res = await executeQuery('SELECT COUNT(1) AS cnt FROM dbo.Users WHERE active = 1');
  return Number(res.recordset[0]?.cnt || 0);
};

const findEmailConflict = async (email, excludeUserId) => {
  const res = await executeQuery(
    `SELECT TOP 1 id FROM dbo.Users WHERE LOWER(email) = @email AND id <> @excludeId`,
    {
      email: { type: sql.NVarChar(255), value: String(email).toLowerCase().trim() },
      excludeId: { type: sql.UniqueIdentifier, value: excludeUserId },
    }
  );
  return Boolean(res.recordset[0]);
};

const hashPassword = async (plainPassword) => {
  const salt = await bcrypt.genSalt(10);
  return bcrypt.hash(String(plainPassword), salt);
};

const verifyPassword = async (plainPassword, storedHash) => {
  if (!plainPassword || !storedHash) return false;
  return bcrypt.compare(String(plainPassword), String(storedHash));
};

const createUser = async ({ accountKey, name, email, password, passwordHash = null, role, team, active = true }, tx = null) => {
  const id = newUuid();
  const resolvedTeam = ROLE_TO_TEAM[role] || team;
  const resolvedKey = accountKey || role;
  const finalHash = passwordHash || (await hashPassword(password));
  const now = new Date();

  await executeQuery(
    `INSERT INTO dbo.Users (id, account_key, name, email, password_hash, role, team, team_key, active, created_at, updated_at)
     VALUES (@id, @accountKey, @name, @email, @passwordHash, @role, @team, @teamKey, @active, @now, @now)`,
    {
      id: { type: sql.UniqueIdentifier, value: id },
      accountKey: { type: sql.NVarChar(32), value: resolvedKey },
      name: { type: sql.NVarChar(150), value: String(name).trim() },
      email: { type: sql.NVarChar(255), value: String(email).toLowerCase().trim() },
      passwordHash: { type: sql.NVarChar(255), value: finalHash },
      role: { type: sql.NVarChar(32), value: role },
      team: { type: sql.NVarChar(64), value: resolvedTeam },
      teamKey: { type: sql.NVarChar(32), value: role },
      active: { type: sql.Bit, value: active ? 1 : 0 },
      now: { type: sql.DateTime2(3), value: now },
    },
    tx
  );
  return findById(id, { includePassword: false }, tx);
};

const updateUser = async (id, fields = {}, tx = null) => {
  const setClauses = ['updated_at = @updatedAt'];
  const params = {
    id: { type: sql.UniqueIdentifier, value: id },
    updatedAt: { type: sql.DateTime2(3), value: new Date() },
  };

  if (fields.accountKey !== undefined) {
    setClauses.push('account_key = @accountKey');
    params.accountKey = { type: sql.NVarChar(32), value: fields.accountKey };
  }
  if (fields.name !== undefined) {
    setClauses.push('name = @name');
    params.name = { type: sql.NVarChar(150), value: String(fields.name).trim() };
  }
  if (fields.email !== undefined) {
    setClauses.push('email = @email');
    params.email = { type: sql.NVarChar(255), value: String(fields.email).toLowerCase().trim() };
  }
  if (fields.role !== undefined) {
    setClauses.push('role = @role', 'team_key = @teamKey');
    params.role = { type: sql.NVarChar(32), value: fields.role };
    params.teamKey = { type: sql.NVarChar(32), value: fields.role };
  }
  if (fields.team !== undefined) {
    setClauses.push('team = @team');
    params.team = { type: sql.NVarChar(64), value: fields.team };
  }
  if (fields.active !== undefined) {
    setClauses.push('active = @active');
    params.active = { type: sql.Bit, value: fields.active ? 1 : 0 };
  }
  if (fields.newPassword !== undefined && String(fields.newPassword) !== '') {
    const newHash = await hashPassword(String(fields.newPassword));
    setClauses.push('password_hash = @passwordHash');
    params.passwordHash = { type: sql.NVarChar(255), value: newHash };
  }

  await executeQuery(
    `UPDATE dbo.Users SET ${setClauses.join(', ')} WHERE id = @id`,
    params,
    tx
  );
  return findById(id, { includePassword: false }, tx);
};

const deactivateLegacyNonFixedUsers = async (allowedRoles = []) => {
  const params = {};
  const placeholders = allowedRoles.map((r, idx) => {
    const k = `r${idx}`;
    params[k] = { type: sql.NVarChar(32), value: r };
    return `@${k}`;
  });
  const res = await executeQuery(
    `UPDATE dbo.Users
     SET active = 0, updated_at = SYSUTCDATETIME()
     WHERE active = 1
       AND LOWER(email) <> N'admin@visteon.com'
       AND (role NOT IN (${placeholders.join(',')}) OR account_key IS NULL)`,
    params
  );
  return res.rowsAffected?.[0] || 0;
};

const purgeAllUsers = async (tx = null) => {
  await executeQuery('DELETE FROM dbo.Users', {}, tx);
};

module.exports = {
  findByEmail,
  findById,
  findByAccountKeyOrEmail,
  findFixedUsers,
  countActiveUsers,
  findEmailConflict,
  hashPassword,
  verifyPassword,
  createUser,
  updateUser,
  deactivateLegacyNonFixedUsers,
  purgeAllUsers,
};
