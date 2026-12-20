import type { Env } from '../env';
import type { AuthUser } from '../auth';
import {
  comboMembers,
  getBossRow,
  getRun,
  getRunMembers,
  getRunRow,
  getRunsByIds,
  memberView,
  tripOfRun,
  type BossRow,
  type MemberRow,
  type RunRow,
} from '../models';
import {
  allowedTiersOf,
  badRequest,
  comboOf,
  forbidden,
  notFound,
  nowIso,
  parseMemberRole,
  parseMemberStatus,
  parseRunStatus,
  parseTier,
  tierLabel,
} from '../util';

function requireAllowedTier(boss: BossRow, tier: string): string {
  const parsed = parseTier(tier);
  const allowed = allowedTiersOf(boss.name);
  if (allowed.length && parsed !== 'NONE' && !allowed.includes(parsed)) {
    throw badRequest(
      `「${boss.name}」没有 ${tierLabel(parsed)} 难度，可选：${allowed.map(tierLabel).join(' / ')}`,
    );
  }
  return parsed;
}

function requireComboTier(boss: BossRow, tier: string) {
  const combo = comboOf(boss.combo_key);
  if (combo && combo.tier !== tier) {
    throw badRequest(`「${combo.name}」难度固定为 ${combo.tier}`);
  }
}

async function nextRunIndex(env: Env, bossId: number, tier: string): Promise<number> {
  const row = await env.DB.prepare(
    'SELECT COALESCE(MAX(run_index), 0) AS m FROM boss_run WHERE boss_id = ? AND tier = ?',
  ).bind(bossId, tier).first<{ m: number }>();
  return Number(row?.m ?? 0) + 1;
}

async function nextSlotNo(env: Env, runId: number): Promise<number> {
  const row = await env.DB.prepare('SELECT COALESCE(MAX(slot_no), 0) AS m FROM run_member WHERE run_id = ?')
    .bind(runId).first<{ m: number }>();
  return Number(row?.m ?? 0) + 1;
}

function parseSlot(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw badRequest('座位号至少为 1');
  return n;
}

interface CharacterInfo {
  id: number;
  player_id: number;
  player_nickname: string;
  job: string;
  power: number;
}

async function characterInfo(env: Env, id: number): Promise<CharacterInfo | null> {
  return env.DB.prepare(
    `SELECT c.id, c.player_id, p.display_name AS player_nickname, c.job, c.power
       FROM character c JOIN player p ON p.id = c.player_id WHERE c.id = ?`,
  ).bind(id).first<CharacterInfo>();
}

async function findMember(env: Env, runId: number, characterId: number): Promise<MemberRow | null> {
  return env.DB.prepare(
    `SELECT m.id, m.run_id, m.character_id, m.slot_no, m.role, m.status, m.note, m.created_at,
            c.player_id, p.display_name AS player_nickname, c.job, c.power,
            c.note AS character_note, c.main_char
       FROM run_member m
       JOIN character c ON c.id = m.character_id
       JOIN player p ON p.id = c.player_id
      WHERE m.run_id = ? AND m.character_id = ?`,
  ).bind(runId, characterId).first<MemberRow>();
}

async function ensureSinglePlayer(
  env: Env,
  runId: number,
  character: CharacterInfo,
  allowMemberId: number | null,
) {
  if (!character.player_id) return;
  const row = await env.DB.prepare(
    `SELECT m.id, c.job FROM run_member m JOIN character c ON c.id = m.character_id
      WHERE m.run_id = ? AND c.player_id = ? AND (? IS NULL OR m.id <> ?) LIMIT 1`,
  ).bind(runId, character.player_id, allowMemberId, allowMemberId).first<{ id: number; job: string }>();
  if (row) {
    throw badRequest(
      `「${character.player_nickname}」已经在这趟车上了（${row.job}）；同一个 BOSS 不能用两个角色同时打，同一个人同一趟车只能上一个角色`,
    );
  }
}

export async function createRun(env: Env, body: Record<string, unknown>) {
  if (body.bossId == null) throw badRequest('BOSS 不能为空');
  const boss = await getBossRow(env, Number(body.bossId));
  if (!boss) throw notFound(`BOSS 不存在：${body.bossId}`);
  const tier = requireAllowedTier(boss, body.tier == null ? boss.tier : String(body.tier));
  requireComboTier(boss, tier);
  const targets = await comboMembers(env, boss);
  for (const target of targets) {
    requireAllowedTier(target, tier);
    requireComboTier(target, tier);
  }
  const runIndex = body.runIndex == null ? await nextRunIndex(env, boss.id, tier) : Number(body.runIndex);
  if (!Number.isInteger(runIndex) || runIndex < 1) throw badRequest('车次序号至少为 1');
  const status = body.status == null ? 'PLANNED' : parseRunStatus(body.status);
  const now = nowIso();
  const note = body.note == null ? null : String(body.note);
  await env.DB.batch(targets.map((target) => env.DB.prepare(
    `INSERT INTO boss_run (created_at, updated_at, note, run_index, status, tier, boss_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(now, now, note, runIndex, status, tier, target.id)));
  const created = await env.DB.prepare(
    'SELECT id FROM boss_run WHERE boss_id = ? AND tier = ? AND run_index = ?',
  ).bind(boss.id, tier, runIndex).first<{ id: number }>();
  return getRun(env, Number(created!.id));
}

export async function updateRun(env: Env, id: number, body: Record<string, unknown>) {
  const run = await getRunRow(env, id);
  if (!run) throw notFound(`车次不存在：${id}`);
  const trip = await tripOfRun(env, run);
  let bossId = run.boss_id;
  if (body.bossId != null && Number(body.bossId) !== run.boss_id) {
    const targetBoss = await getBossRow(env, Number(body.bossId));
    if (!targetBoss) throw notFound(`BOSS 不存在：${body.bossId}`);
    if (comboOf(run.combo_key) || comboOf(targetBoss.combo_key)) {
      throw badRequest('融合车不能单独改绑 BOSS，请保留整组车次关系');
    }
    const count = await env.DB.prepare('SELECT COUNT(*) AS c FROM run_member WHERE run_id = ?').bind(id)
      .first<{ c: number }>();
    if (Number(count?.c ?? 0) > Number(targetBoss.capacity)) {
      throw badRequest(`无法改到「${targetBoss.name}」：它最多 ${targetBoss.capacity} 人，这趟车已经有 ${count?.c} 个席位`);
    }
    bossId = targetBoss.id;
  }
  const tier = body.tier == null ? run.tier : parseTier(body.tier);
  for (const target of trip) {
    const bossIdForRow = target.id === run.id ? bossId : target.boss_id;
    const boss = await getBossRow(env, bossIdForRow);
    if (!boss) throw notFound(`BOSS 不存在：${bossIdForRow}`);
    requireAllowedTier(boss, tier);
    requireComboTier(boss, tier);
  }
  const runIndex = body.runIndex == null ? null : Number(body.runIndex);
  if (runIndex != null && (!Number.isInteger(runIndex) || runIndex < 1)) throw badRequest('车次序号至少为 1');
  const status = body.status == null ? null : parseRunStatus(body.status);
  const note = body.note === undefined ? run.note : (body.note == null ? null : String(body.note));
  const now = nowIso();
  const statements: D1PreparedStatement[] = [];
  if (runIndex != null) {
    for (const target of trip) {
      statements.push(env.DB.prepare('UPDATE boss_run SET run_index = -id WHERE id = ?').bind(target.id));
    }
  }
  for (const target of trip) {
    const isPrimary = target.id === run.id;
    const nextIndex = runIndex == null ? target.run_index : runIndex;
    const nextStatus = status == null ? target.status : status;
    if (isPrimary) {
      statements.push(env.DB.prepare(
        `UPDATE boss_run SET boss_id = ?, tier = ?, run_index = ?, status = ?, note = ?, updated_at = ?
          WHERE id = ?`,
      ).bind(bossId, tier, nextIndex, nextStatus, note, now, target.id));
    } else {
      statements.push(env.DB.prepare(
        `UPDATE boss_run SET tier = ?, run_index = ?, status = ?, updated_at = ? WHERE id = ?`,
      ).bind(tier, nextIndex, nextStatus, now, target.id));
    }
  }
  await env.DB.batch(statements);
  return getRun(env, id);
}

async function renumberTier(env: Env, bossId: number, tier: string) {
  const rows = await env.DB.prepare(
    'SELECT id, run_index FROM boss_run WHERE boss_id = ? AND tier = ? ORDER BY run_index ASC, id ASC',
  ).bind(bossId, tier).all<{ id: number; run_index: number }>();
  if (!rows.results.length) return;
  const needs = rows.results.some((r, i) => Number(r.run_index) !== i + 1);
  if (!needs) return;
  const statements: D1PreparedStatement[] = rows.results.map((r) =>
    env.DB.prepare('UPDATE boss_run SET run_index = -id WHERE id = ?').bind(r.id));
  rows.results.forEach((r, i) => {
    statements.push(env.DB.prepare('UPDATE boss_run SET run_index = ? WHERE id = ?').bind(i + 1, r.id));
  });
  await env.DB.batch(statements);
}

export async function deleteRun(env: Env, id: number) {
  const run = await getRunRow(env, id);
  if (!run) return;
  const trip = await tripOfRun(env, run);
  const ids = trip.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(',');
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM run_member WHERE run_id IN (${placeholders})`).bind(...ids),
    env.DB.prepare(`DELETE FROM boss_run WHERE id IN (${placeholders})`).bind(...ids),
  ]);
  const seen = new Set<string>();
  for (const target of trip) {
    const key = `${target.boss_id}:${target.tier}`;
    if (seen.has(key)) continue;
    seen.add(key);
    await renumberTier(env, target.boss_id, target.tier);
  }
}

export async function resequence(env: Env, id: number) {
  const run = await getRunRow(env, id);
  if (!run) throw notFound(`车次不存在：${id}`);
  const boss = await getBossRow(env, run.boss_id);
  if (!boss) throw notFound(`BOSS 不存在：${run.boss_id}`);
  const targets = await comboMembers(env, boss);
  const all: { id: number; boss_id: number; tier: string; run_index: number }[] = [];
  for (const target of targets) {
    const rows = await env.DB.prepare(
      'SELECT id, boss_id, tier, run_index FROM boss_run WHERE boss_id = ? ORDER BY tier ASC, run_index ASC, id ASC',
    ).bind(target.id).all<{ id: number; boss_id: number; tier: string; run_index: number }>();
    all.push(...rows.results);
  }
  if (!all.length) return [];
  const finalIndex = new Map<number, number>();
  const counters = new Map<string, number>();
  for (const row of all) {
    const key = `${row.boss_id}:${row.tier}`;
    const next = (counters.get(key) ?? 0) + 1;
    counters.set(key, next);
    finalIndex.set(row.id, next);
  }
  const statements: D1PreparedStatement[] = [];
  for (const row of all) statements.push(env.DB.prepare('UPDATE boss_run SET run_index = -id WHERE id = ?').bind(row.id));
  for (const row of all) {
    statements.push(env.DB.prepare('UPDATE boss_run SET run_index = ? WHERE id = ?').bind(finalIndex.get(row.id), row.id));
  }
  await env.DB.batch(statements);
  return getRunsByIds(env, all.map((r) => r.id));
}

export async function copyRun(env: Env, id: number) {
  const source = await getRunRow(env, id);
  if (!source) throw notFound(`车次不存在：${id}`);
  const trip = await tripOfRun(env, source);
  const newIndex = await nextRunIndex(env, source.boss_id, source.tier);
  const now = nowIso();
  await env.DB.batch(trip.map((row) => env.DB.prepare(
    `INSERT INTO boss_run (created_at, updated_at, note, run_index, status, tier, boss_id)
     VALUES (?, ?, ?, ?, 'PLANNED', ?, ?)`,
  ).bind(now, now, source.note, newIndex, source.tier, row.boss_id)));
  const created = await env.DB.prepare(
    'SELECT id FROM boss_run WHERE boss_id = ? AND tier = ? AND run_index = ?',
  ).bind(source.boss_id, source.tier, newIndex).first<{ id: number }>();
  return getRun(env, Number(created!.id));
}

export async function addMember(env: Env, runId: number, body: Record<string, unknown>) {
  const run = await getRunRow(env, runId);
  if (!run) throw notFound(`车次不存在：${runId}`);
  if (body.characterId == null) throw badRequest('角色不能为空');
  const character = await characterInfo(env, Number(body.characterId));
  if (!character) throw notFound(`角色不存在：${body.characterId}`);
  const trip = await tripOfRun(env, run);
  const role = parseMemberRole(body.role);
  const status = parseMemberStatus(body.status);
  const note = body.note == null ? null : String(body.note);
  const now = nowIso();
  const statements: D1PreparedStatement[] = [];
  for (const target of trip) {
    if (await findMember(env, target.id, character.id)) continue;
    await ensureSinglePlayer(env, target.id, character, null);
    const count = await env.DB.prepare('SELECT COUNT(*) AS c FROM run_member WHERE run_id = ?').bind(target.id)
      .first<{ c: number }>();
    if (Number(count?.c ?? 0) >= Number(target.capacity)) {
      throw badRequest(`「${target.boss_name}」这趟车已满 ${target.capacity} 人，请先移除成员或调整该 BOSS 的人数上限`);
    }
    const slot = parseSlot(body.slotNo) ?? await nextSlotNo(env, target.id);
    statements.push(env.DB.prepare(
      `INSERT INTO run_member (created_at, updated_at, note, role, slot_no, status, character_id, run_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(now, now, note, role, slot, status, character.id, target.id));
  }
  if (statements.length) await env.DB.batch(statements);
  return getRun(env, runId);
}

export async function updateMember(env: Env, memberId: number, body: Record<string, unknown>) {
  const member = await env.DB.prepare('SELECT * FROM run_member WHERE id = ?').bind(memberId)
    .first<{ id: number; run_id: number; slot_no: number; role: string; status: string; note: string | null }>();
  if (!member) throw notFound(`席位不存在：${memberId}`);
  const slot = parseSlot(body.slotNo) ?? Number(member.slot_no);
  const role = body.role == null ? member.role : parseMemberRole(body.role);
  const status = body.status == null ? member.status : parseMemberStatus(body.status);
  const note = body.note === undefined ? member.note : (body.note == null ? null : String(body.note));
  await env.DB.prepare(
    'UPDATE run_member SET slot_no = ?, role = ?, status = ?, note = ?, updated_at = ? WHERE id = ?',
  ).bind(slot, role, status, note, nowIso(), memberId).run();
  return getRun(env, member.run_id);
}

export async function removeMember(env: Env, runId: number, memberId: number) {
  const member = await env.DB.prepare('SELECT * FROM run_member WHERE id = ?').bind(memberId)
    .first<{ id: number; run_id: number; character_id: number }>();
  if (!member) {
    const run = await getRun(env, runId);
    if (!run) throw notFound(`车次不存在：${runId}`);
    return run;
  }
  const run = await getRunRow(env, member.run_id);
  if (!run) throw notFound(`车次不存在：${member.run_id}`);
  const trip = await tripOfRun(env, run);
  const ids = trip.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(',');
  await env.DB.prepare(
    `DELETE FROM run_member WHERE character_id = ? AND run_id IN (${placeholders})`,
  ).bind(member.character_id, ...ids).run();
  return getRun(env, runId);
}

export async function moveMember(env: Env, runId: number, memberId: number, body: Record<string, unknown>) {
  const targetRunId = body.targetRunId == null ? null : Number(body.targetRunId);
  if (targetRunId == null) throw badRequest('目标车次不能为空');
  const member = await env.DB.prepare('SELECT * FROM run_member WHERE id = ?').bind(memberId)
    .first<{ id: number; run_id: number; character_id: number }>();
  const source = member ? await getRunRow(env, member.run_id) : null;
  const target = await getRunRow(env, targetRunId);
  if (!target) throw notFound(`目标车次不存在：${targetRunId}`);
  if (!member || !source) {
    const sourceView = await getRun(env, runId);
    if (!sourceView) throw notFound(`车次不存在：${runId}`);
    return { source: sourceView, target: await getRun(env, targetRunId) };
  }
  if (source.id === targetRunId) throw badRequest('已经在这趟车上了，不用拖动');
  const character = await characterInfo(env, member.character_id);
  if (!character) throw notFound(`角色不存在：${member.character_id}`);
  const combo = Boolean(source.combo_key && source.combo_key === target.combo_key);
  if ((source.combo_key && !combo) || (target.combo_key && !combo)) {
    throw badRequest('融合车成员不能单独挪到其它车次；请整组调车，或先解除融合车标记');
  }
  const sourceTrip = combo ? await tripOfRun(env, source) : [source];
  const targetTrip = combo ? await tripOfRun(env, target) : [target];
  if (combo) {
    const targetBosses = new Set(targetTrip.map((t) => t.boss_id));
    if (sourceTrip.some((s) => !targetBosses.has(s.boss_id))) {
      throw badRequest('目标融合车车次不完整，无法整组调车，请先补齐或修复这趟融合车');
    }
  }
  const now = nowIso();
  const statements: D1PreparedStatement[] = [];
  for (const src of sourceTrip) {
    const dst = combo ? targetTrip.find((t) => t.boss_id === src.boss_id) : target;
    if (!dst) continue;
    const m = await findMember(env, src.id, character.id);
    if (!m) continue;
    if (await findMember(env, dst.id, character.id)) continue;
    await ensureSinglePlayer(env, dst.id, character, null);
    const count = await env.DB.prepare('SELECT COUNT(*) AS c FROM run_member WHERE run_id = ?').bind(dst.id)
      .first<{ c: number }>();
    if (Number(count?.c ?? 0) >= Number(dst.capacity)) {
      throw badRequest(`「${dst.boss_name}」这趟车已满 ${dst.capacity} 人，调不过去`);
    }
    const slot = parseSlot(body.slotNo) ?? await nextSlotNo(env, dst.id);
    statements.push(env.DB.prepare('UPDATE run_member SET run_id = ?, slot_no = ?, updated_at = ? WHERE id = ?')
      .bind(dst.id, slot, now, m.id));
  }
  if (statements.length) await env.DB.batch(statements);
  return { source: await getRun(env, runId), target: await getRun(env, targetRunId) };
}

export async function swapMembers(env: Env, runId: number, memberId: number, body: Record<string, unknown>) {
  if (body.otherMemberId == null) throw badRequest('缺少另一个席位');
  const otherMemberId = Number(body.otherMemberId);
  if (memberId === otherMemberId) throw badRequest('不能和自己换位');
  const a = await env.DB.prepare('SELECT * FROM run_member WHERE id = ?').bind(memberId)
    .first<{ id: number; run_id: number; character_id: number; slot_no: number; role: string; status: string; note: string | null; created_at: string }>();
  const b = await env.DB.prepare('SELECT * FROM run_member WHERE id = ?').bind(otherMemberId)
    .first<{ id: number; run_id: number; character_id: number; slot_no: number; role: string; status: string; note: string | null; created_at: string }>();
  if (!a || !b) {
    const sourceView = await getRun(env, runId);
    if (!sourceView) throw notFound(`车次不存在：${runId}`);
    return { source: sourceView, target: sourceView };
  }
  const runA = await getRunRow(env, a.run_id);
  const runB = await getRunRow(env, b.run_id);
  if (!runA || !runB) throw notFound('车次不存在');
  if (runA.id === runB.id) throw badRequest('两个角色已经在同一趟车上，不用换位');
  if (runA.boss_id !== runB.boss_id) throw badRequest('只能在同一 BOSS 的车次之间换位');
  const combo = Boolean(runA.combo_key && runA.combo_key === runB.combo_key);
  const tripA = combo ? await tripOfRun(env, runA) : [runA];
  const tripB = combo ? await tripOfRun(env, runB) : [runB];
  if (combo) {
    const targetBosses = new Set(tripB.map((t) => t.boss_id));
    if (tripA.some((s) => !targetBosses.has(s.boss_id))) {
      throw badRequest('目标融合车车次不完整，无法整组换位，请先补齐或修复这趟融合车');
    }
  }
  const charA = await characterInfo(env, a.character_id);
  const charB = await characterInfo(env, b.character_id);
  if (!charA || !charB) throw notFound('角色不存在');
  interface Pair { ma: MemberRow; mb: MemberRow; ra: RunRow; rb: RunRow }
  const pairs: Pair[] = [];
  for (const ra of tripA) {
    const rb = combo ? tripB.find((t) => t.boss_id === ra.boss_id) : runB;
    if (!rb) continue;
    const ma = await findMember(env, ra.id, a.character_id);
    const mb = await findMember(env, rb.id, b.character_id);
    if (!ma || !mb) continue;
    await ensureSinglePlayer(env, rb.id, charA, mb.id);
    await ensureSinglePlayer(env, ra.id, charB, ma.id);
    pairs.push({ ma, mb, ra, rb });
  }
  if (pairs.length) {
    const now = nowIso();
    const statements: D1PreparedStatement[] = [];
    for (const p of pairs) {
      statements.push(env.DB.prepare('DELETE FROM run_member WHERE id IN (?, ?)').bind(p.ma.id, p.mb.id));
    }
    for (const p of pairs) {
      statements.push(env.DB.prepare(
        `INSERT INTO run_member (created_at, updated_at, note, role, slot_no, status, character_id, run_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(p.ma.created_at ?? now, now, p.ma.note, p.ma.role, p.mb.slot_no, p.ma.status, p.ma.character_id, p.rb.id));
      statements.push(env.DB.prepare(
        `INSERT INTO run_member (created_at, updated_at, note, role, slot_no, status, character_id, run_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(p.mb.created_at ?? now, now, p.mb.note, p.mb.role, p.ma.slot_no, p.mb.status, p.mb.character_id, p.ra.id));
    }
    await env.DB.batch(statements);
  }
  return { source: await getRun(env, runA.id), target: await getRun(env, runB.id) };
}

export async function replaceMembers(env: Env, runId: number, body: Record<string, unknown>) {
  const run = await getRunRow(env, runId);
  if (!run) throw notFound(`车次不存在：${runId}`);
  const raw = Array.isArray(body.members) ? body.members : [];
  const requests = raw.filter((r): r is Record<string, unknown> => r != null && typeof r === 'object');
  interface Item { characterId: number; role: string; status: string; note: string | null }
  const unique: Item[] = [];
  const seenChars = new Set<number>();
  const seenPlayers = new Set<number>();
  for (const req of requests) {
    if (req.characterId == null) continue;
    const character = await characterInfo(env, Number(req.characterId));
    if (!character) throw notFound(`角色不存在：${req.characterId}`);
    if (seenChars.has(character.id)) continue;
    seenChars.add(character.id);
    if (seenPlayers.has(character.player_id)) {
      throw badRequest(`「${character.player_nickname}」在这趟车里出现了两个角色；同一趟车只能上一个自己的角色`);
    }
    seenPlayers.add(character.player_id);
    unique.push({
      characterId: character.id,
      role: parseMemberRole(req.role),
      status: parseMemberStatus(req.status),
      note: req.note == null ? null : String(req.note),
    });
  }
  const trip = await tripOfRun(env, run);
  for (const target of trip) {
    if (unique.length > Number(target.capacity)) {
      throw badRequest(`「${target.boss_name}」最多 ${target.capacity} 人，当前提交 ${unique.length} 人`);
    }
  }
  const ids = trip.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(',');
  const now = nowIso();
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(`DELETE FROM run_member WHERE run_id IN (${placeholders})`).bind(...ids),
  ];
  for (const target of trip) {
    unique.forEach((item, index) => {
      statements.push(env.DB.prepare(
        `INSERT INTO run_member (created_at, updated_at, note, role, slot_no, status, character_id, run_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(now, now, item.note, item.role, index + 1, item.status, item.characterId, target.id));
    });
  }
  await env.DB.batch(statements);
  return getRun(env, runId);
}

export async function canTouch(env: Env, runId: number, user: AuthUser): Promise<boolean> {
  if (user.canSchedule) return true;
  if (!user.playerId) return false;
  const run = await getRunRow(env, runId);
  if (!run) return false;
  const trip = await tripOfRun(env, run);
  const ids = trip.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(',');
  const row = await env.DB.prepare(
    `SELECT 1 AS ok FROM run_member m JOIN character c ON c.id = m.character_id
      WHERE m.run_id IN (${placeholders}) AND c.player_id = ? LIMIT 1`,
  ).bind(...ids, user.playerId).first();
  return Boolean(row);
}

export async function updateRunStatus(env: Env, runId: number, body: Record<string, unknown>, user: AuthUser) {
  const run = await getRunRow(env, runId);
  if (!run) throw notFound(`车次不存在：${runId}`);
  if (!(await canTouch(env, runId, user))) throw forbidden('你不在这一趟车上，不能标记它的状态');
  const status = parseRunStatus(body.status);
  const trip = await tripOfRun(env, run);
  const now = nowIso();
  await env.DB.batch(trip.map((t) => env.DB.prepare('UPDATE boss_run SET status = ?, updated_at = ? WHERE id = ?')
    .bind(status, now, t.id)));
  return getRun(env, runId);
}

export async function myMembers(env: Env, runId: number, user: AuthUser) {
  if (!user.playerId) return [];
  const members = await getRunMembers(env, runId);
  return members.filter((m) => Number(m.player_id) === user.playerId).map(memberView);
}

export async function playerRuns(env: Env, playerId: number) {
  const rows = await env.DB.prepare(
    `SELECT m.id AS member_id, r.id AS run_id, r.boss_id, b.name AS boss_name, g.name AS group_name,
            r.tier, r.run_index, r.status, b.capacity,
            (SELECT COUNT(*) FROM run_member x WHERE x.run_id = r.id) AS member_count,
            c.id AS character_id, c.job AS character_job, c.power AS character_power
       FROM run_member m
       JOIN character c ON c.id = m.character_id
       JOIN boss_run r ON r.id = m.run_id
       JOIN boss b ON b.id = r.boss_id
       JOIN boss_group g ON g.id = b.group_id
      WHERE c.player_id = ? ORDER BY m.id ASC`,
  ).bind(playerId).all<{
    run_id: number; boss_id: number; boss_name: string; group_name: string; tier: string;
    run_index: number; status: string; member_count: number; capacity: number;
    character_id: number; character_job: string; character_power: number;
  }>();
  return rows.results.map((r) => ({
    runId: Number(r.run_id),
    bossId: Number(r.boss_id),
    bossName: r.boss_name,
    groupName: r.group_name,
    tier: r.tier,
    tierLabel: tierLabel(r.tier),
    runIndex: Number(r.run_index),
    status: r.status,
    memberCount: Number(r.member_count),
    capacity: Number(r.capacity),
    characterId: Number(r.character_id),
    characterJob: r.character_job,
    characterPower: Number(r.character_power),
  }));
}
