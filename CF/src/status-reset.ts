import type { Env } from './env';
import {
  lastMonthlyReset,
  lastWeeklyReset,
  nextMonthlyReset,
  nextWeeklyReset,
  nowIso,
} from './util';

const WEEKLY_KEY = 'run-status-reset-at';
const MONTHLY_KEY = 'run-status-reset-month-at';

async function readMarker(env: Env, key: string): Promise<string | null> {
  const row = await env.DB.prepare('SELECT setting_value FROM app_setting WHERE setting_key = ?')
    .bind(key).first<{ setting_value: string | null }>();
  return row?.setting_value ?? null;
}

/**
 * 惰性补跑：Cloudflare Pages Functions 没有常驻定时线程，改为在读取车次/重置信息时检查。
 * 与 Java 版一致：首次部署只记基准时间，不清数据；错过时间点后下次请求补跑。
 */
export async function maybeResetStatus(env: Env): Promise<void> {
  const now = new Date();
  const nowText = now.toISOString();

  const weeklyDue = lastWeeklyReset(now).toISOString();
  const weeklyLast = await readMarker(env, WEEKLY_KEY);
  if (weeklyLast == null) {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO app_setting (setting_key, setting_value, updated_at) VALUES (?, ?, ?)",
    ).bind(WEEKLY_KEY, weeklyDue, nowText).run();
  } else if (weeklyLast < weeklyDue) {
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE boss_run SET status = 'PLANNED', updated_at = ? WHERE status <> 'PLANNED' AND boss_id IN (SELECT id FROM boss WHERE monthly = 0)",
      ).bind(nowText),
      env.DB.prepare('UPDATE app_setting SET setting_value = ?, updated_at = ? WHERE setting_key = ?')
        .bind(weeklyDue, nowText, WEEKLY_KEY),
    ]);
  }

  const monthlyDue = lastMonthlyReset(now).toISOString();
  const monthlyLast = await readMarker(env, MONTHLY_KEY);
  if (monthlyLast == null) {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO app_setting (setting_key, setting_value, updated_at) VALUES (?, ?, ?)",
    ).bind(MONTHLY_KEY, monthlyDue, nowText).run();
  } else if (monthlyLast < monthlyDue) {
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE boss_run SET status = 'PLANNED', updated_at = ? WHERE status <> 'PLANNED' AND boss_id IN (SELECT id FROM boss WHERE monthly = 1)",
      ).bind(nowText),
      env.DB.prepare('UPDATE app_setting SET setting_value = ?, updated_at = ? WHERE setting_key = ?')
        .bind(monthlyDue, nowText, MONTHLY_KEY),
    ]);
  }
}

export async function statusResetInfo(env: Env) {
  await maybeResetStatus(env);
  const now = new Date();
  const [lastWeekly, lastMonthly] = await Promise.all([
    readMarker(env, WEEKLY_KEY),
    readMarker(env, MONTHLY_KEY),
  ]);
  return {
    lastResetAt: lastWeekly,
    nextResetAt: nextWeeklyReset(now).toISOString(),
    lastMonthlyResetAt: lastMonthly,
    nextMonthlyResetAt: nextMonthlyReset(now).toISOString(),
  };
}

export async function manualResetStatus(env: Env) {
  const now = nowIso();
  const countRow = await env.DB.prepare("SELECT COUNT(*) AS c FROM boss_run WHERE status <> 'PLANNED'")
    .first<{ c: number }>();
  const changed = Number(countRow?.c ?? 0);
  await env.DB.batch([
    env.DB.prepare("UPDATE boss_run SET status = 'PLANNED', updated_at = ? WHERE status <> 'PLANNED'").bind(now),
    env.DB.prepare(
      `INSERT INTO app_setting (setting_key, setting_value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = excluded.updated_at`,
    ).bind(WEEKLY_KEY, now, now),
    env.DB.prepare(
      `INSERT INTO app_setting (setting_key, setting_value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = excluded.updated_at`,
    ).bind(MONTHLY_KEY, now, now),
  ]);
  return { reset: changed, at: now };
}
