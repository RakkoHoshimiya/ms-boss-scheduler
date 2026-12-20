import type { Env } from './env';
import { AppError, badRequest, forbidden, notFound, nowIso, unauthorized } from './util';
import { hashPassword, randomToken, sha256Hex, verifyPassword } from './crypto';

export interface AuthUser {
  id: number;
  username: string;
  displayName: string;
  role: 'ADMIN' | 'VIEWER' | 'EDITOR';
  enabled: boolean;
  canSchedule: boolean;
  playerId: number | null;
  playerNickname: string | null;
  playerQq: string | null;
  mustChangePassword: boolean;
  sessionVersion: number;
}

interface UserRow {
  id: number;
  username: string;
  display_name: string;
  role: string;
  enabled: number;
  can_schedule: number;
  player_id: number | null;
  player_nickname: string | null;
  player_qq: string | null;
  must_change_password: number;
  session_version: number;
  password_hash?: string;
}

const ACCESS_TTL_SECONDS = 7200;
const REFRESH_TTL_SECONDS = 7 * 24 * 3600;

export function rowToUser(row: UserRow): AuthUser {
  const role = (row.role === 'ADMIN' ? 'ADMIN' : 'VIEWER') as 'ADMIN' | 'VIEWER';
  return {
    id: Number(row.id),
    username: row.username,
    displayName: row.display_name,
    role,
    enabled: Boolean(row.enabled),
    canSchedule: role === 'ADMIN' || Boolean(row.can_schedule),
    playerId: row.player_id == null ? null : Number(row.player_id),
    playerNickname: row.player_nickname ?? null,
    playerQq: row.player_qq ?? null,
    mustChangePassword: Boolean(row.must_change_password),
    sessionVersion: Number(row.session_version),
  };
}

export function userView(user: AuthUser) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    playerId: user.playerId,
    playerNickname: user.playerNickname,
    playerQq: user.playerQq,
    mustChangePassword: user.mustChangePassword,
    canSchedule: user.canSchedule,
  };
}

const USER_SELECT = `
  SELECT u.id, u.username, u.display_name, u.role, u.enabled, u.can_schedule,
         u.player_id, p.display_name AS player_nickname, p.qq AS player_qq,
         u.must_change_password, u.session_version, u.password_hash
    FROM app_user u LEFT JOIN player p ON p.id = u.player_id
`;

export async function authenticate(request: Request, env: Env): Promise<AuthUser | null> {
  const token = request.headers.get('gmsr-token');
  if (!token) return null;
  const hash = await sha256Hex(token);
  const now = nowIso();
  const row = await env.DB.prepare(
    `SELECT u.id, u.username, u.display_name, u.role, u.enabled, u.can_schedule,
            u.player_id, p.display_name AS player_nickname, p.qq AS player_qq,
            u.must_change_password, u.session_version, s.session_version AS token_version
       FROM auth_session s
       JOIN app_user u ON u.id = s.user_id
       LEFT JOIN player p ON p.id = u.player_id
      WHERE s.token_hash = ? AND s.expires_at > ?`,
  ).bind(hash, now).first<UserRow & { token_version: number }>();
  if (!row) return null;
  if (!row.enabled || Number(row.token_version) !== Number(row.session_version)) return null;
  return rowToUser(row);
}

export function requireAuth(user: AuthUser | null): AuthUser {
  if (!user) throw unauthorized();
  return user;
}

export function requireSchedule(user: AuthUser | null): AuthUser {
  const u = requireAuth(user);
  if (!u.canSchedule) throw forbidden('没有排班权限');
  return u;
}

export function requireAdmin(user: AuthUser | null): AuthUser {
  const u = requireAuth(user);
  if (u.role !== 'ADMIN') throw forbidden('仅管理员可以操作');
  return u;
}

export function clientIp(request: Request): string {
  return (
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Real-IP') ||
    (request.headers.get('X-Forwarded-For') || '').split(',')[0].trim() ||
    'unknown'
  );
}

function attemptKey(username: string, ip: string) {
  return [`u:${username.trim().toLowerCase()}`, `ip:${ip}`];
}

async function lockedMinutes(env: Env, username: string, ip: string): Promise<number> {
  const now = Date.now();
  let max = 0;
  for (const key of attemptKey(username, ip)) {
    const row = await env.DB.prepare('SELECT locked_until FROM login_attempt WHERE attempt_key = ?')
      .bind(key).first<{ locked_until: string | null }>();
    if (row?.locked_until) {
      const until = new Date(row.locked_until).getTime();
      if (until > now) max = Math.max(max, Math.ceil((until - now) / 60000));
    }
  }
  return max;
}

async function recordFailure(env: Env, username: string, ip: string) {
  const maxAccount = Math.max(3, Number(env.GMSR_LOGIN_MAX_ATTEMPTS || 8));
  const maxIp = Math.max(maxAccount, Number(env.GMSR_LOGIN_MAX_ATTEMPTS_PER_IP || 30));
  const lockMinutes = Math.max(1, Number(env.GMSR_LOGIN_LOCK_MINUTES || 15));
  const now = Date.now();
  const keys = attemptKey(username, ip);
  const limits = [maxAccount, maxIp];
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const row = await env.DB.prepare('SELECT failures, window_start, locked_until FROM login_attempt WHERE attempt_key = ?')
      .bind(key).first<{ failures: number; window_start: string; locked_until: string | null }>();
    let failures = 1;
    let windowStart = now;
    let lockedUntil: string | null = null;
    if (row) {
      const start = new Date(row.window_start).getTime();
      if (now - start <= 900_000) {
        failures = Number(row.failures) + 1;
        windowStart = start;
      }
    }
    if (failures >= limits[i]) {
      lockedUntil = new Date(now + lockMinutes * 60000).toISOString();
      failures = 0;
      windowStart = now;
    }
    await env.DB.prepare(
      `INSERT INTO login_attempt (attempt_key, failures, window_start, locked_until) VALUES (?, ?, ?, ?)
       ON CONFLICT(attempt_key) DO UPDATE SET failures = excluded.failures,
         window_start = excluded.window_start, locked_until = excluded.locked_until`,
    ).bind(key, failures, new Date(windowStart).toISOString(), lockedUntil).run();
  }
}

async function recordSuccess(env: Env, username: string) {
  await env.DB.prepare('DELETE FROM login_attempt WHERE attempt_key = ?')
    .bind(`u:${username.trim().toLowerCase()}`).run();
}

export async function issueSession(env: Env, user: { id: number; sessionVersion: number }) {
  const now = nowIso();
  const accessToken = randomToken(32);
  const refreshToken = randomToken(32);
  const accessHash = await sha256Hex(accessToken);
  const refreshHash = await sha256Hex(refreshToken);
  const accessExpires = new Date(Date.now() + ACCESS_TTL_SECONDS * 1000).toISOString();
  const refreshExpires = new Date(Date.now() + REFRESH_TTL_SECONDS * 1000).toISOString();
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO auth_session (token_hash, user_id, session_version, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
    ).bind(accessHash, user.id, user.sessionVersion, accessExpires, now),
    env.DB.prepare(
      'INSERT INTO refresh_token (token_hash, user_id, session_version, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
    ).bind(refreshHash, user.id, user.sessionVersion, refreshExpires, now),
    env.DB.prepare('DELETE FROM auth_session WHERE expires_at <= ?').bind(now),
    env.DB.prepare('DELETE FROM refresh_token WHERE expires_at <= ?').bind(now),
    env.DB.prepare(
      `DELETE FROM refresh_token WHERE user_id = ? AND token_hash NOT IN
         (SELECT token_hash FROM refresh_token WHERE user_id = ? ORDER BY created_at DESC LIMIT 5)`,
    ).bind(user.id, user.id),
  ]);
  return { token: accessToken, refreshToken, expiresInSeconds: ACCESS_TTL_SECONDS };
}

export async function revokeAllSessions(env: Env, userId: number) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM auth_session WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM refresh_token WHERE user_id = ?').bind(userId),
  ]);
}

export async function login(env: Env, request: Request) {
  const body = await request.json().catch(() => ({})) as { username?: string; password?: string };
  const username = (body.username ?? '').trim();
  const password = body.password ?? '';
  if (!username) throw badRequest('用户名不能为空');
  if (!password) throw badRequest('密码不能为空');
  const ip = clientIp(request);
  const locked = await lockedMinutes(env, username, ip);
  if (locked > 0) throw badRequest(`登录失败次数过多，请 ${locked} 分钟后再试`);
  const row = await env.DB.prepare(`${USER_SELECT} WHERE u.username = ?`).bind(username).first<UserRow>();
  if (!row || !row.enabled || !row.password_hash || !(await verifyPassword(password, row.password_hash))) {
    await recordFailure(env, username, ip);
    throw badRequest('用户名或密码错误');
  }
  await recordSuccess(env, username);
  const user = rowToUser(row);
  const session = await issueSession(env, user);
  return {
    ...session,
    user: userView(user),
    mustChangePassword: user.mustChangePassword,
  };
}

export async function refresh(env: Env, request: Request) {
  const body = await request.json().catch(() => ({})) as { refreshToken?: string };
  const token = body.refreshToken;
  if (!token) throw badRequest('登录已过期，请重新登录');
  const hash = await sha256Hex(token);
  const now = nowIso();
  const consumed = await env.DB.prepare(
    'DELETE FROM refresh_token WHERE token_hash = ? AND expires_at > ? RETURNING user_id, session_version',
  ).bind(hash, now).first<{ user_id: number; session_version: number }>();
  if (!consumed) throw badRequest('登录已过期，请重新登录');
  const row = await env.DB.prepare(`${USER_SELECT} WHERE u.id = ?`).bind(consumed.user_id).first<UserRow>();
  if (!row || !row.enabled) throw badRequest('账号不可用，请重新登录');
  if (Number(row.session_version) !== Number(consumed.session_version)) {
    throw badRequest('登录已失效，请重新登录');
  }
  const user = rowToUser(row);
  const session = await issueSession(env, user);
  return { ...session, user: userView(user), mustChangePassword: user.mustChangePassword };
}

export async function logout(env: Env, request: Request) {
  const body = await request.json().catch(() => ({})) as { refreshToken?: string };
  const access = request.headers.get('gmsr-token');
  const statements: D1PreparedStatement[] = [];
  if (access) {
    statements.push(env.DB.prepare('DELETE FROM auth_session WHERE token_hash = ?').bind(await sha256Hex(access)));
  }
  if (body.refreshToken) {
    statements.push(env.DB.prepare('DELETE FROM refresh_token WHERE token_hash = ?').bind(await sha256Hex(body.refreshToken)));
  }
  if (statements.length) await env.DB.batch(statements);
  return { ok: true };
}

export async function changePassword(env: Env, user: AuthUser, body: { oldPassword?: string; newPassword?: string }) {
  const oldPassword = body.oldPassword ?? '';
  const newPassword = body.newPassword ?? '';
  if (!oldPassword) throw badRequest('原密码不能为空');
  if (!newPassword) throw badRequest('新密码不能为空');
  const row = await env.DB.prepare('SELECT password_hash FROM app_user WHERE id = ?').bind(user.id)
    .first<{ password_hash: string }>();
  if (!row || !(await verifyPassword(oldPassword, row.password_hash))) throw badRequest('原密码不正确');
  if (newPassword.length < 6) throw badRequest('密码长度至少 6 位');
  const hash = await hashPassword(newPassword);
  await env.DB.prepare(
    `UPDATE app_user SET password_hash = ?, must_change_password = 0,
       session_version = session_version + 1, updated_at = ? WHERE id = ?`,
  ).bind(hash, nowIso(), user.id).run();
  await revokeAllSessions(env, user.id);
}

export async function updateOwnDisplayName(env: Env, user: AuthUser, displayName: unknown) {
  const name = (typeof displayName === 'string' ? displayName : '').trim();
  if (!name) throw badRequest('显示名称不能为空');
  if (name.length > 64) throw badRequest('显示名称最长 64 个字');
  if (user.role === 'ADMIN') throw badRequest('管理员账号不支持改名，可以改绑定群友的名字');
  if (name === user.displayName) return userView(user);
  const otherUser = await env.DB.prepare('SELECT id FROM app_user WHERE display_name = ? AND id <> ?')
    .bind(name, user.id).first();
  if (otherUser) throw badRequest(`显示名称「${name}」已经被占用了，换一个吧`);
  const otherPlayer = await env.DB.prepare('SELECT id FROM player WHERE display_name = ?').bind(name).first<{ id: number }>();
  if (otherPlayer && (!user.playerId || Number(otherPlayer.id) !== user.playerId)) {
    throw badRequest(`群友「${name}」已经存在了，换一个吧`);
  }
  const now = nowIso();
  const statements = [
    env.DB.prepare('UPDATE app_user SET display_name = ?, updated_at = ? WHERE id = ?').bind(name, now, user.id),
  ];
  if (user.playerId) {
    statements.push(env.DB.prepare('UPDATE player SET display_name = ?, updated_at = ? WHERE id = ?')
      .bind(name, now, user.playerId));
  }
  await env.DB.batch(statements);
  return userView({ ...user, displayName: name, playerNickname: user.playerId ? name : user.playerNickname });
}

export async function currentUser(env: Env, user: AuthUser) {
  const row = await env.DB.prepare(`${USER_SELECT} WHERE u.id = ?`).bind(user.id).first<UserRow>();
  if (!row) throw notFound('用户不存在');
  return userView(rowToUser(row));
}

export async function listUsers(env: Env) {
  const rows = await env.DB.prepare(`${USER_SELECT} ORDER BY u.id ASC`).all<UserRow>();
  return rows.results.map((r) => userView(rowToUser(r)));
}

export async function createUser(env: Env, body: Record<string, unknown>) {
  const username = String(body.username ?? '').trim();
  const displayName = String(body.displayName ?? '').trim();
  const password = String(body.password ?? '');
  if (!username) throw badRequest('用户名不能为空');
  if (!displayName) throw badRequest('显示名不能为空');
  if (displayName.length > 64) throw badRequest('显示名最长 64 个字');
  if (!password) throw badRequest('密码不能为空');
  if (password.length < 6) throw badRequest('密码长度至少 6 位');
  if (await env.DB.prepare('SELECT id FROM app_user WHERE username = ?').bind(username).first()) {
    throw badRequest(`用户名已存在：${username}`);
  }
  if (await env.DB.prepare('SELECT id FROM app_user WHERE display_name = ?').bind(displayName).first()) {
    throw badRequest(`显示名称「${displayName}」已经被占用了，换一个吧`);
  }
  const role = String(body.role ?? '').trim().toUpperCase() === 'ADMIN' ? 'ADMIN' : 'VIEWER';
  const enabled = body.enabled == null ? true : Boolean(body.enabled);
  const canSchedule = body.canSchedule == null ? true : Boolean(body.canSchedule);
  const playerIdInput = body.playerId == null || body.playerId === '' ? null : Number(body.playerId);
  const now = nowIso();
  const hash = await hashPassword(password);
  let playerId = playerIdInput;
  if (playerId != null) {
    const player = await env.DB.prepare('SELECT id FROM player WHERE id = ?').bind(playerId).first();
    if (!player) throw notFound(`群友不存在：${playerId}`);
  } else {
    const existingPlayer = await env.DB.prepare('SELECT id FROM player WHERE display_name = ?').bind(displayName)
      .first<{ id: number }>();
    if (existingPlayer) {
      playerId = Number(existingPlayer.id);
    } else {
      const maxSort = await env.DB.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM player').first<{ m: number }>();
      const qq = /^\d{5,12}$/.test(username) ? username : null;
      const res = await env.DB.prepare(
        `INSERT INTO player (created_at, updated_at, active, display_name, remark, sort_order, qq)
         VALUES (?, ?, 1, ?, NULL, ?, ?)`,
      ).bind(now, now, displayName, Number(maxSort?.m ?? 0) + 1, qq).run();
      playerId = Number(res.meta.last_row_id);
    }
  }
  const res = await env.DB.prepare(
    `INSERT INTO app_user
     (created_at, updated_at, display_name, enabled, password_hash, role, username, player_id,
      must_change_password, can_schedule, session_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 0)`,
  ).bind(now, now, displayName, enabled ? 1 : 0, hash, role, username, playerId, canSchedule ? 1 : 0).run();
  const row = await env.DB.prepare(`${USER_SELECT} WHERE u.id = ?`).bind(res.meta.last_row_id).first<UserRow>();
  return userView(rowToUser(row!));
}

async function protectLastAdmin(env: Env, user: AuthUser, nextRole: string, nextEnabled: boolean) {
  if (user.role !== 'ADMIN' || !user.enabled) return;
  if (nextRole === 'ADMIN' && nextEnabled) return;
  const others = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM app_user WHERE role = 'ADMIN' AND enabled = 1 AND id <> ?",
  ).bind(user.id).first<{ c: number }>();
  if (!others || Number(others.c) === 0) throw badRequest('至少保留一个已启用的管理员账号');
}

export async function updateUser(env: Env, id: number, body: Record<string, unknown>) {
  const row = await env.DB.prepare(`${USER_SELECT} WHERE u.id = ?`).bind(id).first<UserRow>();
  if (!row) throw notFound(`用户不存在：${id}`);
  const current = rowToUser(row);
  const displayName = String(body.displayName ?? '').trim();
  if (!displayName) throw badRequest('显示名不能为空');
  if (displayName.length > 64) throw badRequest('显示名最长 64 个字');
  const nextRole = body.role == null ? current.role : (String(body.role).trim().toUpperCase() === 'ADMIN' ? 'ADMIN' : 'VIEWER');
  const nextEnabled = body.enabled == null ? current.enabled : Boolean(body.enabled);
  const nextCanSchedule = body.canSchedule == null ? current.canSchedule : Boolean(body.canSchedule);
  await protectLastAdmin(env, current, nextRole, nextEnabled);

  if (displayName !== current.displayName) {
    const otherUser = await env.DB.prepare('SELECT id FROM app_user WHERE display_name = ? AND id <> ?')
      .bind(displayName, id).first();
    if (otherUser) throw badRequest(`显示名称「${displayName}」已经被占用了，换一个吧`);
    const isSelfPlayer = current.playerId != null && displayName === current.playerNickname;
    if (!isSelfPlayer) {
      const otherPlayer = await env.DB.prepare('SELECT id FROM player WHERE display_name = ?').bind(displayName).first();
      if (otherPlayer) throw badRequest(`群友「${displayName}」已经存在了，换一个吧`);
    }
  }

  const accessChanged = nextRole !== current.role || nextEnabled !== current.enabled || nextCanSchedule !== current.canSchedule;
  const passwordInput = body.password == null ? '' : String(body.password);
  const passwordChanged = passwordInput.trim() !== '';
  if (passwordChanged && passwordInput.length < 6) throw badRequest('密码长度至少 6 位');
  const now = nowIso();
  const sets = [
    'display_name = ?', 'role = ?', 'enabled = ?', 'can_schedule = ?', 'updated_at = ?',
  ];
  const values: unknown[] = [displayName, nextRole, nextEnabled ? 1 : 0, nextCanSchedule ? 1 : 0, now];
  if (passwordChanged) {
    sets.push('password_hash = ?', 'must_change_password = 1');
    values.push(await hashPassword(passwordInput));
  }
  const bumpVersion = passwordChanged || accessChanged;
  if (bumpVersion) sets.push('session_version = session_version + 1');
  values.push(id);
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(`UPDATE app_user SET ${sets.join(', ')} WHERE id = ?`).bind(...values),
  ];
  if (current.playerId) {
    statements.push(env.DB.prepare('UPDATE player SET display_name = ?, updated_at = ? WHERE id = ?')
      .bind(displayName, now, current.playerId));
  }
  await env.DB.batch(statements);
  if (bumpVersion) await revokeAllSessions(env, id);
  const updated = await env.DB.prepare(`${USER_SELECT} WHERE u.id = ?`).bind(id).first<UserRow>();
  return userView(rowToUser(updated!));
}

export async function resetUserPassword(env: Env, id: number) {
  const row = await env.DB.prepare(`${USER_SELECT} WHERE u.id = ?`).bind(id).first<UserRow>();
  if (!row) throw notFound(`用户不存在：${id}`);
  const defaultPassword = env.GMSR_PLAYER_PASSWORD || 'gmsr123456';
  const hash = await hashPassword(defaultPassword);
  await env.DB.prepare(
    `UPDATE app_user SET password_hash = ?, must_change_password = 1,
       session_version = session_version + 1, updated_at = ? WHERE id = ?`,
  ).bind(hash, nowIso(), id).run();
  await revokeAllSessions(env, id);
  return { username: row.username, message: '密码已重置，请通知本人尽快登录并设置新密码' };
}

export async function deleteUser(env: Env, id: number) {
  const row = await env.DB.prepare(`${USER_SELECT} WHERE u.id = ?`).bind(id).first<UserRow>();
  if (!row) throw notFound(`用户不存在：${id}`);
  await protectLastAdmin(env, rowToUser(row), 'VIEWER', false);
  await env.DB.prepare('DELETE FROM app_user WHERE id = ?').bind(id).run();
  await revokeAllSessions(env, id);
}
