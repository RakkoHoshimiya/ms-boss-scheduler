export class AppError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const badRequest = (message: string) => new AppError(400, 'BUSINESS_ERROR', message);
export const notFound = (message: string) => new AppError(404, 'NOT_FOUND', message);
export const unauthorized = (message = '请先登录') => new AppError(401, 'UNAUTHORIZED', message);
export const forbidden = (message = '没有操作权限') => new AppError(403, 'FORBIDDEN', message);
export const conflict = (message = '内容已被其他人更新，请重新打开后再试') =>
  new AppError(409, 'CONCURRENT_UPDATE', message);

export function nowIso(): string {
  return new Date().toISOString();
}

export function json(data: unknown, status = 200, extra: HeadersInit = {}): Response {
  const headers = new Headers(extra);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  // 默认禁止浏览器/代理缓存接口响应；公开只读接口在 app.ts 里显式改为短缓存。
  headers.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify(data), { status, headers });
}

export function noContent(): Response {
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}

export async function readJson<T = Record<string, unknown>>(request: Request): Promise<T> {
  try {
    const text = await request.text();
    if (!text) return {} as T;
    return JSON.parse(text) as T;
  } catch {
    throw new AppError(400, 'MALFORMED_BODY', '请求内容格式不正确，请检查后重试');
  }
}

export function parseId(value: string, label = 'ID'): number {
  if (!/^\d+$/.test(value)) throw new AppError(400, 'BAD_REQUEST', `请求参数不合法：${label}`);
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new AppError(400, 'BAD_REQUEST', `请求参数不合法：${label}`);
  return n;
}

export function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : value == null ? null : String(value);
}

export function asInt(value: unknown, fallback: number | null = null): number | null {
  if (value === null || value === undefined || value === '') return fallback;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

export function asBool(value: unknown, fallback = false): boolean {
  if (value === null || value === undefined) return fallback;
  return Boolean(value);
}

export function requiredString(value: unknown, message: string, max?: number): string {
  const s = asString(value)?.trim() ?? '';
  if (!s) throw badRequest(message);
  if (max && s.length > max) throw badRequest(message);
  return s;
}

export function optionalString(value: unknown, max?: number): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value);
  if (max && s.length > max) throw badRequest(`内容最长 ${max} 个字符`);
  return s;
}

export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (m) => `\\${m}`);
}

// ---------------------------------------------------------------------------
// BOSS 难度 / 融合车 / 职业目录（与 Java 版保持一致）
// ---------------------------------------------------------------------------

export const TIER_LABELS: Record<string, string> = {
  E: 'Easy',
  N: 'Normal',
  H: 'Hard',
  C: 'Chaos',
  EX: 'Extreme',
  NONE: '',
};

export const TIER_ORDER = ['E', 'N', 'H', 'C', 'EX'];

export function tierLabel(tier: string | null | undefined): string {
  return TIER_LABELS[(tier ?? 'NONE').toUpperCase()] ?? (tier ?? '');
}

export function parseTier(tier: unknown): string {
  if (tier === null || tier === undefined || String(tier).trim() === '') return 'NONE';
  const value = String(tier).trim().toUpperCase();
  if (!['E', 'N', 'H', 'C', 'EX', 'NONE'].includes(value)) {
    throw badRequest(`未知难度：${tier}`);
  }
  return value;
}

export function parseRunStatus(value: unknown): 'PLANNED' | 'DONE' {
  const v = String(value ?? '').trim().toUpperCase();
  if (v === 'PLANNED' || v === 'DONE') return v;
  throw badRequest(`未知状态：${value}`);
}

export function parseMemberRole(value: unknown, fallback: 'MEMBER' | 'LEADER' | 'SUB' = 'MEMBER') {
  if (value === null || value === undefined || value === '') return fallback;
  const v = String(value).toUpperCase();
  if (v === 'MEMBER' || v === 'LEADER' || v === 'SUB') return v;
  throw badRequest(`未知席位角色：${value}`);
}

export function parseMemberStatus(value: unknown, fallback: 'CONFIRMED' | 'TENTATIVE' | 'ABSENT' = 'CONFIRMED') {
  if (value === null || value === undefined || value === '') return fallback;
  const v = String(value).toUpperCase();
  if (v === 'CONFIRMED' || v === 'TENTATIVE' || v === 'ABSENT') return v;
  throw badRequest(`未知席位状态：${value}`);
}

export const ALLOWED_TIERS: Record<string, string[]> = {
  神选者塞伦: ['N', 'H', 'EX'],
  监视者卡尔洛斯: ['E', 'N', 'C', 'EX'],
  最初的对抗者: ['E', 'N', 'H', 'EX'],
  卡琳: ['E', 'N', 'H', 'EX'],
  灿烂的凶星: ['N', 'H', 'C'],
  林波: ['N', 'H'],
  斯乌: ['N', 'H', 'C', 'EX'],
  戴米安: ['N', 'H'],
  绿水灵王: ['N', 'H', 'C'],
  老黑能量车: ['H', 'EX'],
  贝罗娜: ['E', 'N', 'H'],
  瓦尔德里克斯: ['N', 'H'],
  路西德: ['E', 'N', 'H'],
  威尔: ['E', 'N', 'H'],
  至暗魔晶: ['N', 'C', 'H'],
  觉醒希拉: ['N', 'H'],
  敦凯尔: ['N', 'H'],
};

export function allowedTiersOf(name: string): string[] {
  return ALLOWED_TIERS[(name ?? '').trim()] ?? [];
}

export const COMBO_MYSTIC_7 = {
  key: 'mystic-7',
  name: '融合车（7 连）',
  description: '戴米安 → 绿水灵王 → 路西德 → 威尔 → 至暗魔晶 → 觉醒希拉 → 敦凯尔，要打全打',
  tier: 'H',
  bossNames: ['戴米安', '绿水灵王', '路西德', '威尔', '至暗魔晶', '觉醒希拉', '敦凯尔'],
};

export function comboOf(key: string | null | undefined) {
  return key === COMBO_MYSTIC_7.key ? COMBO_MYSTIC_7 : null;
}

const JOB_ALIASES: Record<string, string> = {
  阴阳师: 'Kanna',
  陰陽師: 'Kanna',
  칸나: 'Kanna',
  Onmyoji: 'Kanna',
  onmyoji: 'Kanna',
  KANNA: 'Kanna',
  kanna: 'Kanna',
};

export function canonicalJob(job: unknown): string {
  const trimmed = (asString(job) ?? '').trim();
  return JOB_ALIASES[trimmed] ?? trimmed;
}

export function sameJob(a: unknown, b: unknown): boolean {
  return canonicalJob(a).toLowerCase() === canonicalJob(b).toLowerCase();
}

export function normalizeTiers(tiers: unknown, defaultTier: string): string | null {
  const keep = new Set<string>();
  if (Array.isArray(tiers)) {
    for (const t of tiers) {
      const v = String(t ?? '').trim().toUpperCase();
      if (v && v !== 'NONE' && TIER_ORDER.includes(v)) keep.add(v);
    }
  } else if (typeof tiers === 'string') {
    for (const t of tiers.split(',')) {
      const v = t.trim().toUpperCase();
      if (v && v !== 'NONE' && TIER_ORDER.includes(v)) keep.add(v);
    }
  }
  if (defaultTier && defaultTier !== 'NONE') keep.add(defaultTier);
  const ordered = TIER_ORDER.filter((t) => keep.has(t));
  return ordered.length ? ordered.join(',') : null;
}

export function tiersOf(tier: string, tiers: string | null | undefined): string[] {
  const raw = (tiers ?? '').trim();
  if (!raw) return tier === 'NONE' ? [] : [tier];
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const v = part.trim().toUpperCase();
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 时间：重置时间点（Asia/Shanghai = UTC+8，无夏令时）
// ---------------------------------------------------------------------------

function shanghaiParts(now: Date) {
  const d = new Date(now.getTime() + 8 * 3600 * 1000);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), dow: d.getUTCDay() };
}

/** 上海本地某天 08:00 对应的 UTC 时间（上海 08:00 = UTC 00:00）。 */
function shanghai8amUtc(y: number, m: number, d: number): Date {
  return new Date(Date.UTC(y, m, d, 0, 0, 0, 0));
}

export function nextWeeklyReset(now: Date): Date {
  const p = shanghaiParts(now);
  let delta = (4 - p.dow + 7) % 7; // Thursday
  let candidate = shanghai8amUtc(p.y, p.m, p.d + delta);
  if (candidate.getTime() <= now.getTime()) {
    candidate = shanghai8amUtc(p.y, p.m, p.d + delta + 7);
  }
  return candidate;
}

export function lastWeeklyReset(now: Date): Date {
  const p = shanghaiParts(now);
  let delta = (p.dow - 4 + 7) % 7;
  let candidate = shanghai8amUtc(p.y, p.m, p.d - delta);
  if (candidate.getTime() > now.getTime()) {
    candidate = shanghai8amUtc(p.y, p.m, p.d - delta - 7);
  }
  return candidate;
}

export function nextMonthlyReset(now: Date): Date {
  const p = shanghaiParts(now);
  let candidate = shanghai8amUtc(p.y, p.m, 1);
  if (candidate.getTime() <= now.getTime()) {
    candidate = shanghai8amUtc(p.y, p.m + 1, 1);
  }
  return candidate;
}

export function lastMonthlyReset(now: Date): Date {
  const p = shanghaiParts(now);
  let candidate = shanghai8amUtc(p.y, p.m, 1);
  if (candidate.getTime() > now.getTime()) {
    candidate = shanghai8amUtc(p.y, p.m - 1, 1);
  }
  return candidate;
}

export function shanghaiDateKey(now = new Date()): string {
  const d = new Date(now.getTime() + 8 * 3600 * 1000);
  return `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`;
}
