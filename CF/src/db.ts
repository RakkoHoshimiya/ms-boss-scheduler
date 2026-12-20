import type { Env } from './env';
import { hashPassword } from './crypto';
import { nowIso } from './util';

let bootstrapPromise: Promise<void> | null = null;

/**
 * 首次请求时补齐管理员与群友账号（对应 Java 版的 AdminAccountInitializer /
 * PlayerAccountInitializer）。种子业务数据已由 migrations/0002_seed.sql 导入。
 */
export function ensureBootstrap(env: Env): Promise<void> {
  if (!bootstrapPromise) {
    bootstrapPromise = doBootstrap(env).catch((err) => {
      bootstrapPromise = null;
      throw err;
    });
  }
  return bootstrapPromise;
}

async function doBootstrap(env: Env): Promise<void> {
  const marker = await env.DB.prepare(
    "SELECT setting_value FROM app_setting WHERE setting_key = 'bootstrap-v1'",
  ).first<{ setting_value: string }>();
  if (marker) return;

  const now = nowIso();
  const adminUsername = (env.GMSR_ADMIN_USER || 'admin').trim();
  const adminPassword = env.GMSR_ADMIN_PASSWORD || 'gmsr123456';
  const defaultPlayerPassword = env.GMSR_PLAYER_PASSWORD || 'gmsr123456';

  const userCount = await env.DB.prepare('SELECT COUNT(*) AS c FROM app_user').first<{ c: number }>();
  if (!userCount || Number(userCount.c) === 0) {
    const hash = await hashPassword(adminPassword);
    await env.DB.prepare(
      `INSERT OR IGNORE INTO app_user
       (created_at, updated_at, display_name, enabled, password_hash, role, username, player_id,
        must_change_password, can_schedule, session_version)
       VALUES (?, ?, '管理员', 1, ?, 'ADMIN', ?, NULL, 0, 1, 0)`,
    ).bind(now, now, hash, adminUsername).run();
  }

  const players = await env.DB.prepare(
    'SELECT id, display_name, qq FROM player ORDER BY sort_order ASC, id ASC',
  ).all<{ id: number; display_name: string; qq: string | null }>();
  const playerHash = await hashPassword(defaultPlayerPassword);
  for (const player of players.results) {
    const bound = await env.DB.prepare('SELECT id FROM app_user WHERE player_id = ?').bind(player.id).first();
    if (bound) continue;
    const username = player.qq && /^\d{5,12}$/.test(player.qq) ? player.qq : player.display_name;
    const existing = await env.DB.prepare('SELECT id, player_id FROM app_user WHERE username = ?')
      .bind(username)
      .first<{ id: number; player_id: number | null }>();
    if (existing) {
      if (existing.player_id == null) {
        await env.DB.prepare('UPDATE app_user SET player_id = ?, updated_at = ? WHERE id = ?')
          .bind(player.id, now, existing.id).run();
      }
      continue;
    }
    await env.DB.prepare(
      `INSERT OR IGNORE INTO app_user
       (created_at, updated_at, display_name, enabled, password_hash, role, username, player_id,
        must_change_password, can_schedule, session_version)
       VALUES (?, ?, ?, 1, ?, 'VIEWER', ?, ?, 1, 1, 0)`,
    ).bind(now, now, player.display_name, playerHash, username, player.id).run();
  }

  await env.DB.prepare(
    "INSERT OR REPLACE INTO app_setting (setting_key, setting_value, updated_at) VALUES ('bootstrap-v1', 'done', ?)",
  ).bind(now).run();
}
