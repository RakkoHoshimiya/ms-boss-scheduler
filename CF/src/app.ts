import type { Env } from './env';
import { ensureBootstrap } from './db';
import {
  authenticate,
  changePassword,
  createUser,
  currentUser,
  deleteUser,
  listUsers,
  login,
  logout,
  refresh,
  requireAdmin,
  requireAuth,
  requireSchedule,
  resetUserPassword,
  updateOwnDisplayName,
  updateUser,
  type AuthUser,
} from './auth';
import {
  AppError,
  badRequest,
  json,
  noContent,
  notFound,
  parseId,
  readJson,
} from './util';
import { getBoss, getRun, listBosses, listGroups, listRuns } from './models';
import {
  createBoss,
  createGroup,
  deleteBoss,
  deleteGroup,
  updateBoss,
  updateGroup,
} from './handlers/bosses';
import {
  addMember,
  copyRun,
  createRun,
  deleteRun,
  moveMember,
  myMembers,
  playerRuns,
  removeMember,
  replaceMembers,
  resequence,
  swapMembers,
  updateMember,
  updateRun,
  updateRunStatus,
} from './handlers/runs';
import {
  createCharacter,
  createMyCharacter,
  createPlayer,
  deleteCharacter,
  deleteMyCharacter,
  deletePlayer,
  listCharacters,
  myCharacters,
  updateCharacter,
  updateMyCharacter,
  updatePlayer,
} from './handlers/players';
import {
  createNote,
  deleteDraft,
  deleteNote,
  deleteNoteAttachment,
  discardAttachment,
  downloadNoteAttachment,
  downloadStagedAttachment,
  forkDraft,
  listDraftTrash,
  listDrafts,
  listNotes,
  noteDetail,
  pinNote,
  restoreDraft,
  restoreNote,
  saveDraft,
  stageAttachment,
  trashNotes,
  updateNote,
  uploadNoteAttachment,
} from './handlers/notes';
import { voiceRooms, voiceToken } from './handlers/voice';
import { manualResetStatus, maybeResetStatus, resetInfoFromMarkers, statusResetInfo } from './status-reset';

const MUST_CHANGE_ALLOWED = new Set([
  'POST /api/auth/login',
  'GET /api/auth/me',
  'POST /api/auth/password',
  'POST /api/auth/logout',
  'POST /api/auth/refresh',
  'GET /api/client-info',
  'GET /api/health',
  'GET /api/status-reset',
]);

function corsHeaders(env: Env, request: Request): Headers {
  const headers = new Headers();
  const origin = request.headers.get('Origin');
  const configured = (env.GMSR_CORS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (origin && configured.length) {
    const allow = configured.includes('*') || configured.includes(origin);
    if (allow) {
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Access-Control-Allow-Credentials', 'true');
      headers.set('Vary', 'Origin');
      headers.set('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      headers.set('Access-Control-Allow-Headers', 'Content-Type, gmsr-token');
      headers.set('Access-Control-Max-Age', '3600');
    }
  }
  return headers;
}

function withCors(response: Response, headers: Headers): Response {
  if (![...headers.keys()].length) return response;
  const merged = new Headers(response.headers);
  headers.forEach((value, key) => merged.set(key, value));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers: merged });
}

function mapError(error: unknown): Response {
  if (error instanceof AppError) {
    return json({ code: error.code, message: error.message }, error.status);
  }
  const raw = error instanceof Error ? error.message : String(error);
  if (raw.includes('no such table')) {
    return json({
      code: 'DATABASE_NOT_INITIALIZED',
      message: 'D1 数据库尚未初始化，请先执行 wrangler d1 migrations apply gmsr-scheduler --remote',
    }, 503);
  }
  if (raw.includes('SQLITE_CONSTRAINT') || raw.includes('UNIQUE constraint failed')
    || raw.includes('FOREIGN KEY constraint failed') || raw.includes('CHECK constraint failed')) {
    if (raw.includes('UNIQUE constraint failed')) {
      return json({ code: 'DUPLICATE', message: '已经存在相同的记录' }, 400);
    }
    if (raw.includes('FOREIGN KEY constraint failed')) {
      return json({ code: 'REFERENCED_DATA', message: '这条数据还被其它记录引用，请先处理关联数据' }, 400);
    }
    let message = '数据不满足约束，操作未完成';
    const match = raw.match(/D1_ERROR:\s*([^:]+?)(?::\s*SQLITE_CONSTRAINT|$)/);
    if (match && /[\u4e00-\u9fff]/.test(match[1])) message = match[1].trim();
    return json({ code: 'CONSTRAINT_VIOLATION', message }, 400);
  }
  console.error('未处理异常', error);
  return json({ code: 'INTERNAL_ERROR', message: '服务器内部错误，请稍后重试' }, 500);
}

function clientInfo(request: Request) {
  const ua = request.headers.get('User-Agent') || '';
  const mobile = /Mobile|Android.*Mobile|iPhone|iPod|Windows Phone|IEMobile|BlackBerry|Opera Mini/i.test(ua);
  const tablet = /iPad|Tablet|Android(?!.*Mobile)|Silk|Kindle|PlayBook/i.test(ua);
  const touch = /Mobile|Android|iPhone|iPad|iPod|Touch|Tablet/i.test(ua);
  const device = mobile ? 'mobile' : tablet ? 'tablet' : 'desktop';
  return { device, isMobile: device === 'mobile', isTablet: device === 'tablet', touch: touch || device !== 'desktop', ua: ua.slice(0, 300) };
}

interface RateBucket {
  start: number;
  count: number;
}

const rateBuckets = new Map<string, RateBucket>();

/**
 * 轻量应用层限流：每个 isolate 内按 IP + 用途做固定窗口计数。
 * 它挡不住分布式攻击，但能避免单个来源的突发请求持续打满 Functions/D1；
 * 真正的边缘限流、WAF、Bot 防护需要把 Pages 绑定到 Cloudflare 自定义域名 zone。
 */
function checkRateLimit(request: Request, method: string): Response | null {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/')) return null;
  const ip = request.headers.get('CF-Connecting-IP')
    || (request.headers.get('X-Forwarded-For') || '').split(',')[0].trim()
    || 'unknown';
  let limit = 600;
  let bucket = 'api';
  if (url.pathname === '/api/auth/login') {
    limit = 20;
    bucket = 'login';
  } else if (url.pathname.includes('/attachments') && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    limit = 30;
    bucket = 'upload';
  } else if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    limit = 120;
    bucket = 'write';
  }
  const windowMs = 60_000;
  const now = Date.now();
  const key = `${bucket}:${ip}`;
  const current = rateBuckets.get(key);
  if (!current || now - current.start >= windowMs) {
    if (rateBuckets.size > 5000) {
      for (const [k, v] of rateBuckets) {
        if (now - v.start >= windowMs) rateBuckets.delete(k);
      }
    }
    rateBuckets.set(key, { start: now, count: 1 });
    return null;
  }
  current.count++;
  if (current.count > limit) {
    const retryAfter = Math.max(1, Math.ceil((current.start + windowMs - now) / 1000));
    return json(
      { code: 'RATE_LIMITED', message: '请求过于频繁，请稍后再试' },
      429,
      { 'Retry-After': String(retryAfter) },
    );
  }
  return null;
}

/** 匿名可读的公开接口：允许在边缘短缓存，减少重复请求对 D1 的压力。 */
function publicCacheKey(request: Request, method: string): Request | null {
  if (method !== 'GET') return null;
  // 登录用户走实时数据，避免刚编辑完看到旧缓存。
  if (request.headers.get('gmsr-token')) return null;
  const url = new URL(request.url);
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts[0] !== 'api') return null;
  const isId = (value: string | undefined) => Boolean(value && /^\d+$/.test(value));
  const publicPath = (
    (parts[1] === 'runs' && (parts.length === 2 || (parts.length === 3 && isId(parts[2]))))
    || (parts[1] === 'bosses' && (
      parts.length === 2
      || (parts.length === 3 && isId(parts[2]))
      || (parts.length === 4 && isId(parts[2]) && parts[3] === 'runs')
    ))
    || (parts[1] === 'boss-groups' && parts.length === 2)
    || (parts[1] === 'status-reset' && parts.length === 2)
    || (parts[1] === 'board' && parts.length === 2)
  );
  if (!publicPath) return null;
  // 忽略 query string，避免用随机查询参数绕过缓存。
  return new Request(`${url.origin}${url.pathname}`, { method: 'GET' });
}

export async function handleRequest(
  request: Request,
  env: Env,
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<Response> {
  const cors = corsHeaders(env, request);
  const method = request.method.toUpperCase();
  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors });
  }
  const limited = checkRateLimit(request, method);
  if (limited) return withCors(limited, cors);

  const cacheKey = publicCacheKey(request, method);
  const edgeCache = cacheKey
    ? (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default
    : undefined;
  if (cacheKey && edgeCache) {
    try {
      const hit = await edgeCache.match(cacheKey);
      if (hit) return withCors(hit, cors);
    } catch {
      // 缓存不可用时直接回源，不影响接口可用性。
    }
  }
  let response: Response;
  try {
    response = await route(request, env);
  } catch (error) {
    response = mapError(error);
  }
  if (cacheKey && edgeCache && response.status === 200) {
    try {
      const headers = new Headers(response.headers);
      headers.set('Cache-Control', 'public, max-age=30, s-maxage=30');
      headers.delete('Set-Cookie');
      const cacheable = new Response(response.body, { status: 200, headers });
      const put = edgeCache.put(cacheKey, cacheable.clone());
      if (waitUntil) waitUntil(put);
      else await put;
      return withCors(cacheable, cors);
    } catch {
      // 写缓存失败时返回原响应；上面的 response.body 已被读取则重新回源。
      if (!response.bodyUsed) return withCors(response, cors);
      try {
        response = await route(request, env);
      } catch (error) {
        response = mapError(error);
      }
    }
  }
  return withCors(response, cors);
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const segments = url.pathname.split('/').filter(Boolean);
  if (segments[0] !== 'api') throw notFound('接口不存在');
  const p = segments.slice(1);
  const path = `/api${p.length ? '/' + p.join('/') : ''}`;

  try {
    await ensureBootstrap(env);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('no such table')) {
      throw new AppError(
        503,
        'DATABASE_NOT_INITIALIZED',
        'D1 数据库尚未初始化，请先执行 wrangler d1 migrations apply gmsr-scheduler --remote',
      );
    }
    throw error;
  }

  let user: AuthUser | null = null;
  try {
    user = await authenticate(request, env);
  } catch (error) {
    console.error('鉴权查询失败', error);
    throw new AppError(503, 'STORAGE_UNAVAILABLE', '会话服务暂时不可用，请稍后重试');
  }
  if (user?.mustChangePassword && !MUST_CHANGE_ALLOWED.has(`${method} ${path}`)) {
    throw new AppError(403, 'MUST_CHANGE_PASSWORD', '首次登录必须先设置新密码');
  }

  // ---------------- 公开接口 ----------------
  if (method === 'GET' && p[0] === 'health' && p.length === 1) {
    return json({ status: 'UP', service: 'gmsr-scheduler' });
  }
  if (method === 'GET' && p[0] === 'client-info' && p.length === 1) {
    return json(clientInfo(request));
  }
  if (method === 'GET' && p[0] === 'status-reset' && p.length === 1) {
    return json(await statusResetInfo(env));
  }
  if (method === 'GET' && p[0] === 'board' && p.length === 1) {
    const markers = await maybeResetStatus(env);
    const [runs, bosses, myRuns] = await Promise.all([
      listRuns(env),
      listBosses(env),
      user?.playerId ? playerRuns(env, user.playerId) : Promise.resolve([]),
    ]);
    return json({ runs, bosses, resetInfo: resetInfoFromMarkers(markers), myRuns });
  }
  if (method === 'POST' && p[0] === 'auth' && p[1] === 'login' && p.length === 2) {
    return json(await login(env, request));
  }
  if (method === 'POST' && p[0] === 'auth' && p[1] === 'refresh' && p.length === 2) {
    return json(await refresh(env, request));
  }
  if (method === 'POST' && p[0] === 'auth' && p[1] === 'logout' && p.length === 2) {
    return json(await logout(env, request));
  }
  if (method === 'GET' && p[0] === 'runs' && p.length === 1) {
    await maybeResetStatus(env);
    return json(await listRuns(env));
  }
  if (method === 'GET' && p[0] === 'runs' && p.length === 2) {
    await maybeResetStatus(env);
    const run = await getRun(env, parseId(p[1], '车次 ID'));
    if (!run) throw notFound(`车次不存在：${p[1]}`);
    return json(run);
  }
  if (method === 'GET' && p[0] === 'boss-groups' && p.length === 1) {
    return json(await listGroups(env));
  }
  if (method === 'GET' && p[0] === 'bosses' && p.length === 1) {
    return json(await listBosses(env));
  }
  if (method === 'GET' && p[0] === 'bosses' && p.length === 2) {
    const boss = await getBoss(env, parseId(p[1], 'BOSS ID'));
    if (!boss) throw notFound(`BOSS 不存在：${p[1]}`);
    return json(boss);
  }
  if (method === 'GET' && p[0] === 'bosses' && p[2] === 'runs' && p.length === 3) {
    await maybeResetStatus(env);
    const bossId = parseId(p[1], 'BOSS ID');
    const runs = await listRuns(env);
    return json(runs.filter((r) => Number(r.bossId) === bossId));
  }

  // ---------------- 认证 / 自助 ----------------
  if (p[0] === 'auth' && p[1] === 'me' && p.length === 2 && method === 'GET') {
    return json(await currentUser(env, requireAuth(user)));
  }
  if (p[0] === 'auth' && p[1] === 'password' && p.length === 2 && method === 'POST') {
    await changePassword(env, requireAuth(user), await readJson(request));
    return noContent();
  }
  if (p[0] === 'auth' && p[1] === 'display-name' && p.length === 2 && method === 'PUT') {
    const body = await readJson(request);
    return json(await updateOwnDisplayName(env, requireAuth(user), body.displayName));
  }

  if (p[0] === 'me' && p[1] === 'characters') {
    const u = requireAuth(user);
    if (p.length === 2 && method === 'GET') return json(await myCharacters(env, u));
    if (p.length === 2 && method === 'POST') return json(await createMyCharacter(env, u, await readJson(request)));
    if (p.length === 3 && method === 'PUT') {
      return json(await updateMyCharacter(env, u, parseId(p[2], '角色 ID'), await readJson(request)));
    }
    if (p.length === 3 && method === 'DELETE') {
      await deleteMyCharacter(env, u, parseId(p[2], '角色 ID'));
      return noContent();
    }
  }

  // ---------------- 群友 / 角色 ----------------
  if (p[0] === 'players' && p.length === 1 && method === 'GET') {
    const u = requireAuth(user);
    const { listPlayers } = await import('./models');
    return json(await listPlayers(env, u));
  }
  if (p[0] === 'players' && p.length === 1 && method === 'POST') {
    requireSchedule(user);
    return json(await createPlayer(env, await readJson(request), requireAuth(user)));
  }
  if (p[0] === 'players' && p.length === 2) {
    const id = parseId(p[1], '群友 ID');
    if (method === 'GET') {
      const u = requireAuth(user);
      const { getPlayer } = await import('./models');
      const player = await getPlayer(env, id, u);
      if (!player) throw notFound(`群友不存在：${id}`);
      return json(player);
    }
    if (method === 'PUT') {
      requireSchedule(user);
      return json(await updatePlayer(env, id, await readJson(request), requireAuth(user)));
    }
    if (method === 'DELETE') {
      requireSchedule(user);
      await deletePlayer(env, id);
      return noContent();
    }
  }
  if (p[0] === 'players' && p[2] === 'runs' && p.length === 3 && method === 'GET') {
    requireAuth(user);
    return json(await playerRuns(env, parseId(p[1], '群友 ID')));
  }
  if (p[0] === 'characters' && p.length === 1 && method === 'GET') {
    requireAuth(user);
    return json(await listCharacters(env));
  }
  if (p[0] === 'characters' && p.length === 1 && method === 'POST') {
    requireSchedule(user);
    return json(await createCharacter(env, await readJson(request)));
  }
  if (p[0] === 'characters' && p.length === 2 && method === 'PUT') {
    requireSchedule(user);
    return json(await updateCharacter(env, parseId(p[1], '角色 ID'), await readJson(request)));
  }
  if (p[0] === 'characters' && p.length === 2 && method === 'DELETE') {
    requireSchedule(user);
    await deleteCharacter(env, parseId(p[1], '角色 ID'));
    return noContent();
  }

  // ---------------- BOSS / 分组（写操作） ----------------
  if (p[0] === 'boss-groups' && p.length === 1 && method === 'POST') {
    requireSchedule(user);
    return json(await createGroup(env, await readJson(request)));
  }
  if (p[0] === 'boss-groups' && p.length === 2 && method === 'PUT') {
    requireSchedule(user);
    return json(await updateGroup(env, parseId(p[1], '分组 ID'), await readJson(request)));
  }
  if (p[0] === 'boss-groups' && p.length === 2 && method === 'DELETE') {
    requireSchedule(user);
    await deleteGroup(env, parseId(p[1], '分组 ID'));
    return noContent();
  }
  if (p[0] === 'bosses' && p.length === 1 && method === 'POST') {
    requireSchedule(user);
    return json(await createBoss(env, await readJson(request)));
  }
  if (p[0] === 'bosses' && p.length === 2 && method === 'PUT') {
    requireSchedule(user);
    return json(await updateBoss(env, parseId(p[1], 'BOSS ID'), await readJson(request)));
  }
  if (p[0] === 'bosses' && p.length === 2 && method === 'DELETE') {
    requireSchedule(user);
    await deleteBoss(env, parseId(p[1], 'BOSS ID'));
    return noContent();
  }

  // ---------------- 车次 ----------------
  if (p[0] === 'runs' && p.length === 1 && method === 'POST') {
    requireSchedule(user);
    return json(await createRun(env, await readJson(request)));
  }
  if (p[0] === 'runs' && p.length === 2 && method === 'PUT') {
    requireSchedule(user);
    return json(await updateRun(env, parseId(p[1], '车次 ID'), await readJson(request)));
  }
  if (p[0] === 'runs' && p.length === 2 && method === 'DELETE') {
    requireSchedule(user);
    await deleteRun(env, parseId(p[1], '车次 ID'));
    return noContent();
  }
  if (p[0] === 'runs' && p[2] === 'copy' && p.length === 3 && method === 'POST') {
    requireSchedule(user);
    return json(await copyRun(env, parseId(p[1], '车次 ID')));
  }
  if (p[0] === 'runs' && p[2] === 'resequence' && p.length === 3 && method === 'POST') {
    requireSchedule(user);
    return json(await resequence(env, parseId(p[1], '车次 ID')));
  }
  if (p[0] === 'runs' && p[2] === 'status' && p.length === 3 && method === 'PUT') {
    const u = requireAuth(user);
    return json(await updateRunStatus(env, parseId(p[1], '车次 ID'), await readJson(request), u));
  }
  if (p[0] === 'runs' && p[2] === 'my-members' && p.length === 3 && method === 'GET') {
    const u = requireAuth(user);
    return json(await myMembers(env, parseId(p[1], '车次 ID'), u));
  }
  if (p[0] === 'runs' && p[2] === 'members' && p.length === 3) {
    requireSchedule(user);
    const runId = parseId(p[1], '车次 ID');
    if (method === 'POST') return json(await addMember(env, runId, await readJson(request)));
    if (method === 'PUT') {
      const body = await readJson(request);
      return json(await replaceMembers(env, runId, body));
    }
  }
  if (p[0] === 'runs' && p[2] === 'members' && p.length === 4) {
    requireSchedule(user);
    const runId = parseId(p[1], '车次 ID');
    const memberId = parseId(p[3], '席位 ID');
    if (method === 'PUT') return json(await updateMember(env, memberId, await readJson(request)));
    if (method === 'DELETE') return json(await removeMember(env, runId, memberId));
  }
  if (p[0] === 'runs' && p[2] === 'members' && p[4] === 'move' && p.length === 5 && method === 'POST') {
    requireSchedule(user);
    return json(await moveMember(env, parseId(p[1], '车次 ID'), parseId(p[3], '席位 ID'), await readJson(request)));
  }
  if (p[0] === 'runs' && p[2] === 'members' && p[4] === 'swap' && p.length === 5 && method === 'POST') {
    requireSchedule(user);
    return json(await swapMembers(env, parseId(p[1], '车次 ID'), parseId(p[3], '席位 ID'), await readJson(request)));
  }

  // ---------------- 语音 ----------------
  if (p[0] === 'voice' && p[1] === 'rooms' && p.length === 2 && method === 'GET') {
    requireAuth(user);
    return json(await voiceRooms(env));
  }
  if (p[0] === 'voice' && p[1] === 'rooms' && p[3] === 'token' && p.length === 4 && method === 'POST') {
    return json(await voiceToken(env, p[2], requireAuth(user)));
  }

  // ---------------- 攻略便签 ----------------
  if (p[0] === 'notes') {
    const u = requireAuth(user);
    if (p.length === 1 && method === 'GET') return json(await listNotes(env));
    if (p.length === 1 && method === 'POST') return json(await createNote(env, await readJson(request), u));
    if (p[1] === 'trash' && p.length === 2 && method === 'GET') return json(await trashNotes(env));
    if (p[1] === 'attachments') {
      if (p.length === 2 && method === 'POST') return json(await stageAttachment(env, request, u));
      if (p.length === 3 && method === 'GET') return await downloadStagedAttachment(env, p[2], u, false);
      if (p.length === 3 && method === 'DELETE') {
        await discardAttachment(env, p[2], u);
        return noContent();
      }
      if (p.length === 4 && p[3] === 'preview' && method === 'GET') {
        return await downloadStagedAttachment(env, p[2], u, true);
      }
    }
    if (p[1] === 'drafts') {
      if (p.length === 2 && method === 'GET') return json(await listDrafts(env, u));
      if (p[2] === 'trash' && p.length === 3 && method === 'GET') return json(await listDraftTrash(env, u));
      if (p[2] === 'fork' && p.length === 3 && method === 'POST') {
        return json(await forkDraft(env, await readJson(request), u));
      }
      if (p.length === 3 && method === 'PUT') return json(await saveDraft(env, p[2], await readJson(request), u));
      if (p.length === 3 && method === 'DELETE') {
        await deleteDraft(env, p[2], u);
        return noContent();
      }
      if (p.length === 4 && p[3] === 'restore' && method === 'POST') return json(await restoreDraft(env, p[2], u));
    }
    const id = parseId(p[1], '便签 ID');
    if (p.length === 2 && method === 'GET') return json(await noteDetail(env, id));
    if (p.length === 2 && method === 'PUT') return json(await updateNote(env, id, await readJson(request), u));
    if (p.length === 2 && method === 'DELETE') {
      await deleteNote(env, id);
      return noContent();
    }
    if (p[2] === 'restore' && p.length === 3 && method === 'POST') return json(await restoreNote(env, id));
    if (p[2] === 'pin' && p.length === 3 && method === 'PUT') return json(await pinNote(env, id, await readJson(request), u));
    if (p[2] === 'attachments' && p.length === 3 && method === 'POST') {
      return json(await uploadNoteAttachment(env, id, request, u));
    }
    if (p[2] === 'attachments' && p.length === 4 && method === 'GET') {
      return await downloadNoteAttachment(env, id, p[3], u);
    }
    if (p[2] === 'attachments' && p.length === 4 && method === 'DELETE') {
      await deleteNoteAttachment(env, id, p[3], u);
      return noContent();
    }
  }

  // ---------------- 管理员 ----------------
  if (p[0] === 'admin') {
    requireAdmin(user);
    if (p[1] === 'users' && p.length === 2 && method === 'GET') return json(await listUsers(env));
    if (p[1] === 'users' && p.length === 2 && method === 'POST') {
      return json(await createUser(env, await readJson(request)));
    }
    if (p[1] === 'users' && p.length === 3 && method === 'PUT') {
      return json(await updateUser(env, parseId(p[2], '用户 ID'), await readJson(request)));
    }
    if (p[1] === 'users' && p.length === 3 && method === 'DELETE') {
      await deleteUser(env, parseId(p[2], '用户 ID'));
      return noContent();
    }
    if (p[1] === 'users' && p[3] === 'reset-password' && p.length === 4 && method === 'POST') {
      return json(await resetUserPassword(env, parseId(p[2], '用户 ID')));
    }
    if (p[1] === 'runs' && p[2] === 'reset-status' && p.length === 3 && method === 'POST') {
      return json(await manualResetStatus(env));
    }
  }

  throw notFound('接口不存在');
}
