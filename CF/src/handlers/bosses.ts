import type { Env } from '../env';
import { getBoss, getBossRow, groupView, listGroups } from '../models';
import {
  allowedTiersOf,
  badRequest,
  notFound,
  normalizeTiers,
  nowIso,
  parseTier,
  requiredString,
  TIER_LABELS,
  tierLabel,
} from '../util';

function ensureTiersAllowed(name: string, tiers: string | null) {
  const allowed = allowedTiersOf(name);
  if (!allowed.length || !tiers) return;
  for (const tier of tiers.split(',')) {
    if (!allowed.includes(tier)) {
      throw badRequest(
        `「${name}」在游戏里没有 ${tierLabel(tier)} 难度（可选：${allowed.map(tierLabel).join(' / ')}）`,
      );
    }
  }
}

export async function createGroup(env: Env, body: Record<string, unknown>) {
  const name = requiredString(body.name, '分组名称不能为空');
  const now = nowIso();
  const count = await env.DB.prepare('SELECT COUNT(*) AS c FROM boss_group').first<{ c: number }>();
  const sortOrder = body.sortOrder == null ? Number(count?.c ?? 0) + 1 : Number(body.sortOrder);
  const res = await env.DB.prepare(
    'INSERT INTO boss_group (created_at, updated_at, name, note, sort_order) VALUES (?, ?, ?, ?, ?)',
  ).bind(now, now, name, body.note ?? null, sortOrder).run();
  const rows = await listGroups(env);
  return rows.find((g) => g.id === Number(res.meta.last_row_id));
}

export async function updateGroup(env: Env, id: number, body: Record<string, unknown>) {
  const existing = await env.DB.prepare('SELECT id, sort_order FROM boss_group WHERE id = ?').bind(id).first();
  if (!existing) throw notFound(`分组不存在：${id}`);
  const name = requiredString(body.name, '分组名称不能为空');
  const other = await env.DB.prepare('SELECT id FROM boss_group WHERE name = ? AND id <> ?').bind(name, id).first();
  if (other) throw badRequest('已经存在相同的分组名称');
  const sortOrder = body.sortOrder == null ? null : Number(body.sortOrder);
  await env.DB.prepare(
    'UPDATE boss_group SET name = ?, note = ?, sort_order = COALESCE(?, sort_order), updated_at = ? WHERE id = ?',
  ).bind(name, body.note ?? null, sortOrder, nowIso(), id).run();
  const rows = await listGroups(env);
  return rows.find((g) => g.id === id);
}

export async function deleteGroup(env: Env, id: number) {
  const group = await env.DB.prepare('SELECT id FROM boss_group WHERE id = ?').bind(id).first();
  if (!group) throw notFound(`分组不存在：${id}`);
  const bosses = await env.DB.prepare('SELECT id FROM boss WHERE group_id = ?').bind(id).all<{ id: number }>();
  const statements: D1PreparedStatement[] = [];
  for (const b of bosses.results) {
    statements.push(
      env.DB.prepare('DELETE FROM run_member WHERE run_id IN (SELECT id FROM boss_run WHERE boss_id = ?)').bind(b.id),
    );
    statements.push(env.DB.prepare('DELETE FROM boss_run WHERE boss_id = ?').bind(b.id));
    statements.push(env.DB.prepare('DELETE FROM boss WHERE id = ?').bind(b.id));
  }
  statements.push(env.DB.prepare('DELETE FROM boss_group WHERE id = ?').bind(id));
  await env.DB.batch(statements);
}

export async function createBoss(env: Env, body: Record<string, unknown>) {
  const name = requiredString(body.name, 'BOSS 名称不能为空');
  const groupId = body.groupId == null ? null : Number(body.groupId);
  if (groupId == null) throw badRequest('必须指定 BOSS 所属分组');
  const group = await env.DB.prepare('SELECT id FROM boss_group WHERE id = ?').bind(groupId).first();
  if (!group) throw notFound(`分组不存在：${groupId}`);
  const tier = parseTier(body.tier ?? 'NONE');
  const capacity = body.capacity == null ? 6 : Number(body.capacity);
  if (!Number.isFinite(capacity) || capacity < 1) throw badRequest('队伍人数至少 1 人');
  let tiers: string | null = null;
  if (body.tiers !== null && body.tiers !== undefined) {
    tiers = normalizeTiers(body.tiers, tier);
    ensureTiersAllowed(name, tiers);
  }
  const enabled = body.enabled == null ? true : Boolean(body.enabled);
  const monthly = body.monthly == null ? false : Boolean(body.monthly);
  const iconKey = body.iconKey == null || String(body.iconKey).trim() === '' ? null : String(body.iconKey).trim();
  const note = body.note == null ? null : String(body.note);
  const now = nowIso();
  let sortOrder = body.sortOrder == null ? null : Number(body.sortOrder);
  if (sortOrder == null) {
    const row = await env.DB.prepare('SELECT COUNT(*) AS c FROM boss WHERE group_id = ?').bind(groupId).first<{ c: number }>();
    sortOrder = Number(row?.c ?? 0) + 1;
  }
  const res = await env.DB.prepare(
    `INSERT INTO boss (created_at, updated_at, capacity, enabled, name, note, sort_order, tier, group_id,
                       icon_key, tiers, combo_key, monthly)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
  ).bind(now, now, capacity, enabled ? 1 : 0, name, note, sortOrder, tier, groupId, iconKey, tiers, monthly ? 1 : 0).run();
  return getBoss(env, Number(res.meta.last_row_id));
}

export async function updateBoss(env: Env, id: number, body: Record<string, unknown>) {
  const boss = await getBossRow(env, id);
  if (!boss) throw notFound(`BOSS 不存在：${id}`);
  const name = requiredString(body.name, 'BOSS 名称不能为空');
  const groupId = body.groupId == null ? Number(boss.group_id) : Number(body.groupId);
  const group = await env.DB.prepare('SELECT id FROM boss_group WHERE id = ?').bind(groupId).first();
  if (!group) throw notFound(`分组不存在：${groupId}`);
  const tier = body.tier == null || String(body.tier).trim() === '' ? 'NONE' : parseTier(body.tier);
  const capacity = body.capacity == null ? Number(boss.capacity) : Number(body.capacity);
  if (!Number.isFinite(capacity) || capacity < 1) throw badRequest('队伍人数至少 1 人');
  if (capacity < Number(boss.capacity)) {
    const over = await env.DB.prepare(
      `SELECT r.id, COUNT(m.id) AS c FROM boss_run r JOIN run_member m ON m.run_id = r.id
        WHERE r.boss_id = ? GROUP BY r.id HAVING COUNT(m.id) > ? LIMIT 1`,
    ).bind(id, capacity).first<{ id: number; c: number }>();
    if (over) throw badRequest(`容量不能改成 ${capacity}：车次 ${over.id} 已经有 ${over.c} 个席位`);
  }
  let tiers: string | null = boss.tiers;
  if (body.tiers !== null && body.tiers !== undefined) {
    tiers = normalizeTiers(body.tiers, tier);
    ensureTiersAllowed(name, tiers);
  }
  const enabled = body.enabled == null ? Boolean(boss.enabled) : Boolean(body.enabled);
  const monthly = body.monthly == null ? Boolean(boss.monthly) : Boolean(body.monthly);
  const iconKey = body.iconKey === undefined
    ? boss.icon_key
    : (body.iconKey == null || String(body.iconKey).trim() === '' ? null : String(body.iconKey).trim());
  const note = body.note === undefined ? boss.note : (body.note == null ? null : String(body.note));
  const sortOrder = body.sortOrder == null ? Number(boss.sort_order) : Number(body.sortOrder);
  await env.DB.prepare(
    `UPDATE boss SET capacity = ?, enabled = ?, name = ?, note = ?, sort_order = ?, tier = ?,
       group_id = ?, icon_key = ?, tiers = ?, monthly = ?, updated_at = ? WHERE id = ?`,
  ).bind(capacity, enabled ? 1 : 0, name, note, sortOrder, tier, groupId, iconKey, tiers, monthly ? 1 : 0, nowIso(), id).run();
  return getBoss(env, id);
}

export async function deleteBoss(env: Env, id: number) {
  const boss = await getBossRow(env, id);
  if (!boss) throw notFound(`BOSS 不存在：${id}`);
  if (boss.combo_key && boss.combo_key.trim()) {
    const siblings = await env.DB.prepare(
      'SELECT COUNT(*) AS c FROM boss WHERE combo_key = ? AND id <> ?',
    ).bind(boss.combo_key, id).first<{ c: number }>();
    if (Number(siblings?.c ?? 0) > 0) {
      throw badRequest(`「${boss.name}」属于融合车，不能单独删除；请先在 BOSS 设置里解除融合车标记，或整组一起删除`);
    }
  }
  await env.DB.batch([
    env.DB.prepare('DELETE FROM run_member WHERE run_id IN (SELECT id FROM boss_run WHERE boss_id = ?)').bind(id),
    env.DB.prepare('DELETE FROM boss_run WHERE boss_id = ?').bind(id),
    env.DB.prepare('DELETE FROM boss WHERE id = ?').bind(id),
  ]);
}

export { groupView, TIER_LABELS };
