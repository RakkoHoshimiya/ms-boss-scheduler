import type { Env } from '../env';
import type { AuthUser } from '../auth';
import {
  characterView,
  getPlayer,
  listAllCharacters,
  type CharacterRow,
  type PlayerRow,
} from '../models';
import {
  badRequest,
  canonicalJob,
  forbidden,
  notFound,
  nowIso,
  requiredString,
  sameJob,
} from '../util';

function normalizeQq(qq: unknown): string | null {
  if (qq == null) return null;
  const s = String(qq).trim();
  return s === '' ? null : s;
}

async function validateQq(env: Env, qq: unknown, selfId: number | null) {
  const normalized = normalizeQq(qq);
  if (normalized == null) return;
  if (!/^\d{5,12}$/.test(normalized)) throw badRequest(`QQ 号格式不正确：${normalized}`);
  const other = await env.DB.prepare('SELECT id, display_name FROM player WHERE qq = ?')
    .bind(normalized).first<{ id: number; display_name: string }>();
  if (other && (selfId == null || Number(other.id) !== selfId)) {
    throw badRequest(`这个 QQ 号已经绑定给「${other.display_name}」了`);
  }
}

async function ensureJobUnique(env: Env, playerId: number, playerNickname: string, job: string, selfId: number | null) {
  const target = canonicalJob(job);
  if (!target) return;
  const rows = await env.DB.prepare('SELECT id, job FROM character WHERE player_id = ?').bind(playerId)
    .all<{ id: number; job: string }>();
  const dup = rows.results.find((c) => (selfId == null || Number(c.id) !== selfId) && sameJob(c.job, target));
  if (dup) {
    throw badRequest(`「${playerNickname}」已经有 ${target} 这个角色了（同一职业不能重复登记，阴阳师与 Kanna 视为同一职业）`);
  }
}

async function characterById(env: Env, id: number): Promise<CharacterRow | null> {
  return env.DB.prepare(
    `SELECT c.id, c.player_id, p.display_name AS player_nickname, c.job, c.power,
            c.main_char, c.note, c.sort_order
       FROM character c JOIN player p ON p.id = c.player_id WHERE c.id = ?`,
  ).bind(id).first<CharacterRow>();
}

export async function createPlayer(env: Env, body: Record<string, unknown>, user: AuthUser) {
  const nickname = requiredString(body.nickname, '显示名称不能为空');
  if (await env.DB.prepare('SELECT id FROM player WHERE display_name = ?').bind(nickname).first()) {
    throw badRequest(`显示名称已存在：${nickname}`);
  }
  await validateQq(env, body.qq, null);
  const now = nowIso();
  const count = await env.DB.prepare('SELECT COUNT(*) AS c FROM player').first<{ c: number }>();
  const sortOrder = body.sortOrder == null ? Number(count?.c ?? 0) + 1 : Number(body.sortOrder);
  const active = body.active == null ? true : Boolean(body.active);
  const res = await env.DB.prepare(
    'INSERT INTO player (created_at, updated_at, active, display_name, remark, sort_order, qq) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).bind(now, now, active ? 1 : 0, nickname, body.remark == null ? null : String(body.remark), sortOrder, normalizeQq(body.qq)).run();
  return getPlayer(env, Number(res.meta.last_row_id), user);
}

export async function updatePlayer(env: Env, id: number, body: Record<string, unknown>, user: AuthUser) {
  const player = await env.DB.prepare('SELECT * FROM player WHERE id = ?').bind(id).first<PlayerRow>();
  if (!player) throw notFound(`群友不存在：${id}`);
  const nickname = requiredString(body.nickname, '显示名称不能为空');
  const other = await env.DB.prepare('SELECT id FROM player WHERE display_name = ? AND id <> ?').bind(nickname, id).first();
  if (other) throw badRequest(`群友昵称已存在：${nickname}`);
  await validateQq(env, body.qq, id);
  const boundUser = await env.DB.prepare('SELECT id FROM app_user WHERE player_id = ?').bind(id).first<{ id: number }>();
  if (boundUser) {
    const dupUser = await env.DB.prepare('SELECT id FROM app_user WHERE display_name = ? AND id <> ?')
      .bind(nickname, boundUser.id).first();
    if (dupUser) throw badRequest(`显示名称「${nickname}」已经被占用了，换一个吧`);
  }
  const now = nowIso();
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE player SET display_name = ?, qq = ?, remark = ?, active = COALESCE(?, active),
         sort_order = COALESCE(?, sort_order), updated_at = ? WHERE id = ?`,
    ).bind(
      nickname, normalizeQq(body.qq), body.remark == null ? null : String(body.remark),
      body.active == null ? null : (Boolean(body.active) ? 1 : 0),
      body.sortOrder == null ? null : Number(body.sortOrder), now, id,
    ),
  ];
  if (boundUser) {
    statements.push(env.DB.prepare('UPDATE app_user SET display_name = ?, updated_at = ? WHERE id = ?')
      .bind(nickname, now, boundUser.id));
  }
  await env.DB.batch(statements);
  return getPlayer(env, id, user);
}

export async function deletePlayer(env: Env, id: number) {
  const player = await env.DB.prepare('SELECT id FROM player WHERE id = ?').bind(id).first();
  if (!player) throw notFound(`群友不存在：${id}`);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM run_member WHERE character_id IN (SELECT id FROM character WHERE player_id = ?)').bind(id),
    env.DB.prepare('DELETE FROM character WHERE player_id = ?').bind(id),
    env.DB.prepare('UPDATE app_user SET player_id = NULL WHERE player_id = ?').bind(id),
    env.DB.prepare('DELETE FROM player WHERE id = ?').bind(id),
  ]);
}

export async function listCharacters(env: Env) {
  const rows = await listAllCharacters(env);
  return rows.map(characterView);
}

export async function createCharacter(env: Env, body: Record<string, unknown>) {
  if (body.playerId == null) throw badRequest('群友不能为空');
  const playerId = Number(body.playerId);
  const player = await env.DB.prepare('SELECT * FROM player WHERE id = ?').bind(playerId).first<PlayerRow>();
  if (!player) throw notFound(`群友不存在：${playerId}`);
  const job = canonicalJob(requiredString(body.job, '职业不能为空'));
  if (body.power == null) throw badRequest('战力不能为空');
  const power = Number(body.power);
  if (!Number.isFinite(power) || power < 0) throw badRequest('战力不能为负数');
  await ensureJobUnique(env, playerId, player.display_name, job, null);
  const now = nowIso();
  const count = await env.DB.prepare('SELECT COUNT(*) AS c FROM character WHERE player_id = ?').bind(playerId)
    .first<{ c: number }>();
  const sortOrder = body.sortOrder == null ? Number(count?.c ?? 0) + 1 : Number(body.sortOrder);
  const res = await env.DB.prepare(
    `INSERT INTO character (created_at, updated_at, job, main_char, note, power, sort_order, player_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(now, now, job, body.mainChar ? 1 : 0, body.note == null ? null : String(body.note), power, sortOrder, playerId).run();
  const row = await characterById(env, Number(res.meta.last_row_id));
  return characterView(row!);
}

export async function updateCharacter(env: Env, id: number, body: Record<string, unknown>) {
  const character = await characterById(env, id);
  if (!character) throw notFound(`角色不存在：${id}`);
  if (body.playerId == null) throw badRequest('群友不能为空');
  const playerId = Number(body.playerId);
  const player = await env.DB.prepare('SELECT * FROM player WHERE id = ?').bind(playerId).first<PlayerRow>();
  if (!player) throw notFound(`群友不存在：${playerId}`);
  if (Number(character.player_id) !== playerId) {
    const memberships = await env.DB.prepare(
      `SELECT m.run_id, b.name AS boss_name FROM run_member m
         JOIN boss_run r ON r.id = m.run_id JOIN boss b ON b.id = r.boss_id
        WHERE m.character_id = ?`,
    ).bind(id).all<{ run_id: number; boss_name: string }>();
    for (const m of memberships.results) {
      const conflict = await env.DB.prepare(
        `SELECT 1 AS ok FROM run_member m2 JOIN character c2 ON c2.id = m2.character_id
          WHERE m2.run_id = ? AND c2.player_id = ? AND m2.character_id <> ? LIMIT 1`,
      ).bind(m.run_id, playerId, id).first();
      if (conflict) {
        throw badRequest(`不能改到「${player.display_name}」名下：车次「${m.boss_name}」里已经有他的另一个角色了`);
      }
    }
  }
  const job = canonicalJob(requiredString(body.job, '职业不能为空'));
  if (body.power == null) throw badRequest('战力不能为空');
  const power = Number(body.power);
  if (!Number.isFinite(power) || power < 0) throw badRequest('战力不能为负数');
  await ensureJobUnique(env, playerId, player.display_name, job, id);
  const sortOrder = body.sortOrder == null ? Number(character.sort_order) : Number(body.sortOrder);
  // 主号标记已从界面移除；旧客户端仍可传 mainChar，不传时保留原值，避免一次普通编辑清掉历史数据。
  const mainChar = body.mainChar === undefined ? Number(character.main_char) : body.mainChar ? 1 : 0;
  await env.DB.prepare(
    `UPDATE character SET job = ?, power = ?, main_char = ?, note = ?, sort_order = ?, player_id = ?, updated_at = ?
      WHERE id = ?`,
  ).bind(job, power, mainChar, body.note == null ? null : String(body.note), sortOrder, playerId, nowIso(), id).run();
  const row = await characterById(env, id);
  return characterView(row!);
}

export async function deleteCharacter(env: Env, id: number) {
  const character = await env.DB.prepare('SELECT id FROM character WHERE id = ?').bind(id).first();
  if (!character) throw notFound(`角色不存在：${id}`);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM run_member WHERE character_id = ?').bind(id),
    env.DB.prepare('DELETE FROM character WHERE id = ?').bind(id),
  ]);
}

export async function myCharacters(env: Env, user: AuthUser) {
  if (!user.playerId) throw forbidden('你的账号还没有绑定群友，请联系管理员');
  const rows = await env.DB.prepare(
    `SELECT c.id, c.player_id, p.display_name AS player_nickname, c.job, c.power,
            c.main_char, c.note, c.sort_order
       FROM character c JOIN player p ON p.id = c.player_id
      WHERE c.player_id = ? ORDER BY c.power DESC, c.id ASC`,
  ).bind(user.playerId).all<CharacterRow>();
  return rows.results.map(characterView);
}

export async function createMyCharacter(env: Env, user: AuthUser, body: Record<string, unknown>) {
  if (!user.playerId) throw forbidden('你的账号还没有绑定群友，请联系管理员');
  const player = await env.DB.prepare('SELECT * FROM player WHERE id = ?').bind(user.playerId).first<PlayerRow>();
  if (!player) throw notFound(`群友不存在：${user.playerId}`);
  const count = await env.DB.prepare('SELECT COUNT(*) AS c FROM character WHERE player_id = ?').bind(user.playerId)
    .first<{ c: number }>();
  if (Number(count?.c ?? 0) >= 12) throw badRequest('一个账号最多登记 12 个角色');
  const job = canonicalJob(requiredString(body.job, '职业不能为空'));
  if (body.power == null) throw badRequest('战力不能为空');
  const power = Number(body.power);
  if (!Number.isFinite(power) || power < 0) throw badRequest('战力不能为负数');
  await ensureJobUnique(env, user.playerId, player.display_name, job, null);
  const now = nowIso();
  const res = await env.DB.prepare(
    `INSERT INTO character (created_at, updated_at, job, main_char, note, power, sort_order, player_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(now, now, job, body.mainChar ? 1 : 0, body.note == null ? null : String(body.note), power,
    Number(count?.c ?? 0) + 1, user.playerId).run();
  const row = await characterById(env, Number(res.meta.last_row_id));
  return characterView(row!);
}

export async function updateMyCharacter(env: Env, user: AuthUser, id: number, body: Record<string, unknown>) {
  if (!user.playerId) throw forbidden('你的账号还没有绑定群友，请联系管理员');
  const character = await characterById(env, id);
  if (!character) throw notFound(`角色不存在：${id}`);
  if (Number(character.player_id) !== user.playerId) throw forbidden('只能修改自己的角色');
  const player = await env.DB.prepare('SELECT * FROM player WHERE id = ?').bind(user.playerId).first<PlayerRow>();
  if (!player) throw notFound(`群友不存在：${user.playerId}`);
  const job = canonicalJob(requiredString(body.job, '职业不能为空'));
  if (body.power == null) throw badRequest('战力不能为空');
  const power = Number(body.power);
  if (!Number.isFinite(power) || power < 0) throw badRequest('战力不能为负数');
  await ensureJobUnique(env, user.playerId, player.display_name, job, id);
  // 主号标记已从界面移除；旧客户端仍可传 mainChar，不传时保留原值。
  const mainChar = body.mainChar === undefined ? Number(character.main_char) : body.mainChar ? 1 : 0;
  await env.DB.prepare(
    'UPDATE character SET job = ?, power = ?, main_char = ?, note = ?, updated_at = ? WHERE id = ?',
  ).bind(job, power, mainChar, body.note == null ? null : String(body.note), nowIso(), id).run();
  const row = await characterById(env, id);
  return characterView(row!);
}

export async function deleteMyCharacter(env: Env, user: AuthUser, id: number) {
  if (!user.playerId) throw forbidden('你的账号还没有绑定群友，请联系管理员');
  const character = await env.DB.prepare('SELECT player_id FROM character WHERE id = ?').bind(id)
    .first<{ player_id: number }>();
  if (!character) throw notFound(`角色不存在：${id}`);
  if (Number(character.player_id) !== user.playerId) throw forbidden('只能删除自己的角色');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM run_member WHERE character_id = ?').bind(id),
    env.DB.prepare('DELETE FROM character WHERE id = ?').bind(id),
  ]);
}
