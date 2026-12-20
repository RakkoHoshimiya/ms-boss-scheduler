import type { Env } from '../env';
import type { AuthUser } from '../auth';
import { AppError, badRequest, notFound } from '../util';
import { signJwtHs256 } from '../crypto';

const ROOMS = [
  { id: 'boss-1', name: '语音频道 1', description: '1 号 BOSS 攻坚频道', icon: '🎙' },
  { id: 'boss-2', name: '语音频道 2', description: '2 号 BOSS 攻坚频道', icon: '🎙' },
  { id: 'boss-3', name: '语音频道 3', description: '3 号 BOSS 攻坚频道', icon: '🎙' },
];

function ready(env: Env): boolean {
  return env.GMSR_VOICE_ENABLED === 'true'
    && Boolean(env.GMSR_VOICE_API_KEY?.trim())
    && Boolean(env.GMSR_VOICE_API_SECRET?.trim())
    && Boolean(env.GMSR_VOICE_WS_URL?.trim());
}

function unavailable(): AppError {
  return new AppError(503, 'SERVICE_UNAVAILABLE', '语音功能尚未配置');
}

async function adminToken(env: Env, roomName: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return signJwtHs256({
    iss: env.GMSR_VOICE_API_KEY!.trim(),
    sub: 'gmsr-backend',
    video: { roomList: true, roomAdmin: true, room: roomName, roomJoin: true },
    nbf: now - 10,
    exp: now + 300,
  }, env.GMSR_VOICE_API_SECRET!.trim());
}

async function liveKitPost(env: Env, path: string, body: unknown, roomName: string): Promise<any | null> {
  const base = (env.GMSR_VOICE_HTTP_BASE || 'http://127.0.0.1:7880').replace(/\/+$/, '');
  try {
    const response = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${await adminToken(env, roomName)}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

let presenceCache: { at: number; value: Record<string, string[]> } = { at: 0, value: {} };

async function presence(env: Env): Promise<Record<string, string[]>> {
  if (!ready(env)) return {};
  const now = Date.now();
  if (now - presenceCache.at < 3000) return presenceCache.value;
  const result: Record<string, string[]> = {};
  const rooms = await liveKitPost(env, '/twirp/livekit.RoomService/ListRooms', { names: [] }, '');
  if (rooms && Array.isArray(rooms.rooms)) {
    for (const room of rooms.rooms) {
      const name = String(room?.name ?? '');
      if (!name) continue;
      const count = Number(room?.num_participants ?? 0);
      if (count <= 0) {
        result[name] = [];
        continue;
      }
      const names: string[] = [];
      const people = await liveKitPost(env, '/twirp/livekit.RoomService/ListParticipants', { room: name }, name);
      if (people && Array.isArray(people.participants)) {
        for (const p of people.participants) {
          const label = p?.name && String(p.name).trim() ? String(p.name) : String(p?.identity ?? '');
          if (label) names.push(label);
        }
      }
      while (names.length < count) names.push('语音中');
      result[name] = names;
    }
  }
  presenceCache = { at: now, value: result };
  return result;
}

export async function voiceRooms(env: Env) {
  const online = await presence(env);
  return {
    ready: ready(env),
    wsUrl: ready(env) ? env.GMSR_VOICE_WS_URL!.trim() : null,
    rooms: ROOMS.map((room) => {
      const names = online[room.id] ?? [];
      return { ...room, onlineCount: names.length, online: names };
    }),
  };
}

export async function voiceToken(env: Env, roomId: string, user: AuthUser) {
  if (!ready(env)) throw unavailable();
  const room = ROOMS.find((r) => r.id === roomId);
  if (!room) throw notFound(`语音频道不存在：${roomId}`);
  const now = Math.floor(Date.now() / 1000);
  const identity = `u${user.id}`;
  const canPublish = !user.mustChangePassword;
  const token = await signJwtHs256({
    iss: env.GMSR_VOICE_API_KEY!.trim(),
    sub: identity,
    name: user.displayName,
    video: {
      roomJoin: true,
      room: roomId,
      canPublish,
      canSubscribe: true,
      canPublishData: true,
    },
    metadata: '',
    nbf: now - 10,
    exp: now + 6 * 3600,
  }, env.GMSR_VOICE_API_SECRET!.trim());
  return {
    token,
    wsUrl: env.GMSR_VOICE_WS_URL!.trim(),
    roomId,
    identity,
    displayName: user.displayName,
    canPublish,
  };
}
