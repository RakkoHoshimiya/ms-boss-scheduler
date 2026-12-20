import type { Env } from './env';
import {
  allowedTiersOf,
  comboOf,
  tiersOf,
  tierLabel,
} from './util';
import type { AuthUser as AuthUserType } from './auth';

export interface BossRow {
  id: number;
  group_id: number;
  group_name: string;
  name: string;
  icon_key: string | null;
  tier: string;
  tiers: string | null;
  capacity: number;
  sort_order: number;
  enabled: number;
  note: string | null;
  combo_key: string | null;
  monthly: number;
  run_count?: number;
}

export interface RunRow {
  id: number;
  boss_id: number;
  boss_name: string;
  boss_icon_key: string | null;
  group_name: string;
  capacity: number;
  tier: string;
  run_index: number;
  scheduled: string | null;
  status: string;
  note: string | null;
  combo_key: string | null;
}

export interface MemberRow {
  id: number;
  run_id: number;
  character_id: number;
  slot_no: number;
  role: string;
  status: string;
  note: string | null;
  created_at?: string;
  player_id: number;
  player_nickname: string;
  job: string;
  power: number;
  character_note: string | null;
  main_char: number;
}

export interface PlayerRow {
  id: number;
  display_name: string;
  qq: string | null;
  remark: string | null;
  active: number;
  sort_order: number;
}

export interface CharacterRow {
  id: number;
  player_id: number;
  player_nickname?: string;
  job: string;
  power: number;
  main_char: number;
  note: string | null;
  sort_order: number;
}

export interface GroupRow {
  id: number;
  name: string;
  sort_order: number;
  note: string | null;
  boss_count?: number;
}

export function groupView(g: GroupRow) {
  return {
    id: Number(g.id),
    name: g.name,
    sortOrder: Number(g.sort_order),
    note: g.note,
    bossCount: Number(g.boss_count ?? 0),
  };
}

export function bossView(b: BossRow) {
  const combo = comboOf(b.combo_key);
  return {
    id: Number(b.id),
    groupId: Number(b.group_id),
    groupName: b.group_name,
    name: b.name,
    iconKey: b.icon_key,
    tier: b.tier,
    tierLabel: tierLabel(b.tier),
    tiers: tiersOf(b.tier, b.tiers),
    allowedTiers: allowedTiersOf(b.name),
    capacity: Number(b.capacity),
    sortOrder: Number(b.sort_order),
    enabled: Boolean(b.enabled),
    note: b.note,
    comboKey: b.combo_key,
    comboName: combo ? combo.name : null,
    comboTier: combo ? combo.tier : null,
    runCount: Number(b.run_count ?? 0),
    assignedCount: 0,
    monthly: Boolean(b.monthly),
  };
}

export function memberView(m: MemberRow) {
  return {
    id: Number(m.id),
    characterId: Number(m.character_id),
    playerId: Number(m.player_id),
    playerNickname: m.player_nickname,
    job: m.job,
    power: Number(m.power),
    slotNo: Number(m.slot_no),
    role: m.role,
    status: m.status,
    note: m.note,
    characterNote: m.character_note,
    mainChar: Boolean(m.main_char),
  };
}

export function runView(r: RunRow, members: MemberRow[]) {
  const ms = members.map(memberView);
  return {
    id: Number(r.id),
    bossId: Number(r.boss_id),
    bossName: r.boss_name,
    bossIconKey: r.boss_icon_key,
    groupName: r.group_name,
    tier: r.tier,
    tierLabel: tierLabel(r.tier),
    capacity: Number(r.capacity),
    runIndex: Number(r.run_index),
    scheduled: r.scheduled,
    status: r.status,
    note: r.note,
    memberCount: ms.length,
    powerTotal: ms.reduce((sum, m) => sum + Number(m.power), 0),
    members: ms,
  };
}

export async function listGroups(env: Env) {
  const rows = await env.DB.prepare(
    `SELECT g.id, g.name, g.sort_order, g.note,
            (SELECT COUNT(*) FROM boss b WHERE b.group_id = g.id) AS boss_count
       FROM boss_group g ORDER BY g.sort_order ASC, g.id ASC`,
  ).all<GroupRow>();
  return rows.results.map(groupView);
}

export async function listBosses(env: Env) {
  const rows = await env.DB.prepare(
    `SELECT b.id, b.group_id, g.name AS group_name, b.name, b.icon_key, b.tier, b.tiers,
            b.capacity, b.sort_order, b.enabled, b.note, b.combo_key, b.monthly,
            (SELECT COUNT(*) FROM boss_run r WHERE r.boss_id = b.id) AS run_count
       FROM boss b JOIN boss_group g ON g.id = b.group_id
      ORDER BY g.sort_order ASC, b.sort_order ASC, b.id ASC`,
  ).all<BossRow>();
  return rows.results.map(bossView);
}

export async function getBoss(env: Env, id: number) {
  const row = await env.DB.prepare(
    `SELECT b.id, b.group_id, g.name AS group_name, b.name, b.icon_key, b.tier, b.tiers,
            b.capacity, b.sort_order, b.enabled, b.note, b.combo_key, b.monthly,
            (SELECT COUNT(*) FROM boss_run r WHERE r.boss_id = b.id) AS run_count
       FROM boss b JOIN boss_group g ON g.id = b.group_id WHERE b.id = ?`,
  ).bind(id).first<BossRow>();
  return row ? bossView(row) : null;
}

const RUN_SELECT = `
  SELECT r.id, r.boss_id, b.name AS boss_name, b.icon_key AS boss_icon_key, g.name AS group_name,
         b.capacity, r.tier, r.run_index, r.scheduled, r.status, r.note, b.combo_key
    FROM boss_run r
    JOIN boss b ON b.id = r.boss_id
    JOIN boss_group g ON g.id = b.group_id
`;

const MEMBER_SELECT = `
  SELECT m.id, m.run_id, m.character_id, m.slot_no, m.role, m.status, m.note, m.created_at,
         c.player_id, p.display_name AS player_nickname, c.job, c.power,
         c.note AS character_note, c.main_char
    FROM run_member m
    JOIN character c ON c.id = m.character_id
    JOIN player p ON p.id = c.player_id
`;

export async function listRuns(env: Env) {
  const runs = await env.DB.prepare(
    `${RUN_SELECT} ORDER BY g.sort_order ASC, b.sort_order ASC, r.run_index ASC, r.id ASC`,
  ).all<RunRow>();
  const members = await env.DB.prepare(`${MEMBER_SELECT} ORDER BY m.run_id ASC, m.slot_no ASC, m.id ASC`)
    .all<MemberRow>();
  const byRun = new Map<number, MemberRow[]>();
  for (const m of members.results) {
    const key = Number(m.run_id);
    const list = byRun.get(key) ?? [];
    list.push(m);
    byRun.set(key, list);
  }
  return runs.results.map((r) => runView(r, byRun.get(Number(r.id)) ?? []));
}

export async function getRunRow(env: Env, id: number): Promise<RunRow | null> {
  return env.DB.prepare(`${RUN_SELECT} WHERE r.id = ?`).bind(id).first<RunRow>();
}

export async function getRunMembers(env: Env, runId: number): Promise<MemberRow[]> {
  const rows = await env.DB.prepare(`${MEMBER_SELECT} WHERE m.run_id = ? ORDER BY m.slot_no ASC, m.id ASC`)
    .bind(runId).all<MemberRow>();
  return rows.results;
}

export async function getRun(env: Env, id: number) {
  const row = await getRunRow(env, id);
  if (!row) return null;
  return runView(row, await getRunMembers(env, id));
}

export async function getRunsByIds(env: Env, ids: number[]) {
  const unique = [...new Set(ids.map(Number))];
  if (!unique.length) return [];
  const placeholders = unique.map(() => '?').join(',');
  const runs = await env.DB.prepare(
    `${RUN_SELECT} WHERE r.id IN (${placeholders}) ORDER BY g.sort_order ASC, b.sort_order ASC, r.run_index ASC, r.id ASC`,
  ).bind(...unique).all<RunRow>();
  const members = await env.DB.prepare(
    `${MEMBER_SELECT} WHERE m.run_id IN (${placeholders}) ORDER BY m.run_id ASC, m.slot_no ASC, m.id ASC`,
  ).bind(...unique).all<MemberRow>();
  const byRun = new Map<number, MemberRow[]>();
  for (const m of members.results) {
    const key = Number(m.run_id);
    const list = byRun.get(key) ?? [];
    list.push(m);
    byRun.set(key, list);
  }
  return runs.results.map((r) => runView(r, byRun.get(Number(r.id)) ?? []));
}

export async function getBossRow(env: Env, id: number): Promise<BossRow | null> {
  return env.DB.prepare(
    `SELECT b.id, b.group_id, g.name AS group_name, b.name, b.icon_key, b.tier, b.tiers,
            b.capacity, b.sort_order, b.enabled, b.note, b.combo_key, b.monthly
       FROM boss b JOIN boss_group g ON g.id = b.group_id WHERE b.id = ?`,
  ).bind(id).first<BossRow>();
}

export async function comboMembers(env: Env, boss: BossRow): Promise<BossRow[]> {
  if (!boss.combo_key) return [boss];
  const rows = await env.DB.prepare(
    `SELECT b.id, b.group_id, g.name AS group_name, b.name, b.icon_key, b.tier, b.tiers,
            b.capacity, b.sort_order, b.enabled, b.note, b.combo_key, b.monthly
       FROM boss b JOIN boss_group g ON g.id = b.group_id
      WHERE b.combo_key = ? ORDER BY g.sort_order ASC, b.sort_order ASC, b.id ASC`,
  ).bind(boss.combo_key).all<BossRow>();
  return rows.results.length ? rows.results : [boss];
}

export async function comboMembersByKey(env: Env, comboKey: string | null): Promise<BossRow[]> {
  if (!comboKey) return [];
  const rows = await env.DB.prepare(
    `SELECT b.id, b.group_id, g.name AS group_name, b.name, b.icon_key, b.tier, b.tiers,
            b.capacity, b.sort_order, b.enabled, b.note, b.combo_key, b.monthly
       FROM boss b JOIN boss_group g ON g.id = b.group_id
      WHERE b.combo_key = ? ORDER BY g.sort_order ASC, b.sort_order ASC, b.id ASC`,
  ).bind(comboKey).all<BossRow>();
  return rows.results;
}

/** 同一融合车「同一趟」的全部成员车次；非融合车只返回自己。 */
export async function tripOfRun(env: Env, run: RunRow): Promise<RunRow[]> {
  if (!run.combo_key) return [run];
  const rows = await env.DB.prepare(
    `SELECT r.id, r.boss_id, b.name AS boss_name, b.icon_key AS boss_icon_key, g.name AS group_name,
            b.capacity, r.tier, r.run_index, r.scheduled, r.status, r.note, b.combo_key
       FROM boss_run r
       JOIN boss b ON b.id = r.boss_id
       JOIN boss_group g ON g.id = b.group_id
      WHERE b.combo_key = ? AND r.tier = ? AND r.run_index = ?
      ORDER BY r.id ASC`,
  ).bind(run.combo_key, run.tier, run.run_index).all<RunRow>();
  return rows.results.length ? rows.results : [run];
}

export function characterView(c: CharacterRow) {
  return {
    id: Number(c.id),
    playerId: Number(c.player_id),
    playerNickname: c.player_nickname ?? '',
    job: c.job,
    power: Number(c.power),
    mainChar: Boolean(c.main_char),
    note: c.note,
    sortOrder: Number(c.sort_order),
  };
}

export async function listAllCharacters(env: Env) {
  const rows = await env.DB.prepare(
    `SELECT c.id, c.player_id, p.display_name AS player_nickname, c.job, c.power,
            c.main_char, c.note, c.sort_order
       FROM character c JOIN player p ON p.id = c.player_id
      ORDER BY p.sort_order ASC, c.sort_order ASC, c.id ASC`,
  ).all<CharacterRow>();
  return rows.results;
}

export function playerView(
  p: PlayerRow,
  chars: CharacterRow[],
  canSeeAllQq: boolean,
  myPlayerId: number | null,
) {
  const own = chars
    .slice()
    .sort((a, b) => Number(b.power) - Number(a.power) || Number(a.id) - Number(b.id))
    .map(characterView);
  const qqVisible = canSeeAllQq || Number(p.id) === myPlayerId;
  return {
    id: Number(p.id),
    nickname: p.display_name,
    qq: qqVisible ? p.qq : null,
    hasQq: Boolean(p.qq && p.qq.trim()),
    remark: p.remark,
    active: Boolean(p.active),
    sortOrder: Number(p.sort_order),
    characterCount: own.length,
    characters: own,
  };
}

export async function listPlayers(env: Env, user: AuthUserType) {
  const players = await env.DB.prepare(
    'SELECT id, display_name, qq, remark, active, sort_order FROM player ORDER BY sort_order ASC, id ASC',
  ).all<PlayerRow>();
  const chars = await listAllCharacters(env);
  const byPlayer = new Map<number, CharacterRow[]>();
  for (const c of chars) {
    const key = Number(c.player_id);
    const list = byPlayer.get(key) ?? [];
    list.push(c);
    byPlayer.set(key, list);
  }
  const staff = user.role === 'ADMIN' || user.canSchedule;
  const result = players.results.map((p) => playerView(p, byPlayer.get(Number(p.id)) ?? [], staff, user.playerId));
  result.sort((a, b) => {
    const ap = a.characters.length ? a.characters[0].power : 0;
    const bp = b.characters.length ? b.characters[0].power : 0;
    return bp - ap || a.id - b.id;
  });
  return result;
}

export async function getPlayer(env: Env, id: number, user: AuthUserType) {
  const p = await env.DB.prepare(
    'SELECT id, display_name, qq, remark, active, sort_order FROM player WHERE id = ?',
  ).bind(id).first<PlayerRow>();
  if (!p) return null;
  const chars = await env.DB.prepare(
    `SELECT c.id, c.player_id, p.display_name AS player_nickname, c.job, c.power,
            c.main_char, c.note, c.sort_order
       FROM character c JOIN player p ON p.id = c.player_id
      WHERE c.player_id = ? ORDER BY c.sort_order ASC, c.id ASC`,
  ).bind(id).all<CharacterRow>();
  return playerView(p, chars.results, user.role === 'ADMIN' || user.canSchedule, user.playerId);
}
