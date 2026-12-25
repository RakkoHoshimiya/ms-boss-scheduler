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

export interface ResetMarkers {
  weekly: string | null;
  monthly: string | null;
}

/**
 * 惰性补跑：Cloudflare Pages Functions 没有常驻定时线程，改为在读取车次/重置信息时检查。
 * 与 Java 版一致：首次部署只记基准时间，不清数据；错过时间点后下次请求补跑。
 */
export async function maybeResetStatus(env: Env): Promise<ResetMarkers> {
  const now = new Date();
  const nowText = now.toISOString();
  const weeklyDue = lastWeeklyReset(now).toISOString();
  const monthlyDue = lastMonthlyReset(now).toISOString();

  const [weeklyLast, monthlyLast] = await Promise.all([
    readMarker(env, WEEKLY_KEY),
    readMarker(env, MONTHLY_KEY),
  ]);
  const statements: D1PreparedStatement[] = [];
  let weeklyValue = weeklyLast;
  let monthlyValue = monthlyLast;

  if (weeklyLast == null) {
    statements.push(env.DB.prepare(
      "INSERT OR IGNORE INTO app_setting (setting_key, setting_value, updated_at) VALUES (?, ?, ?)",
    ).bind(WEEKLY_KEY, weeklyDue, nowText));
    weeklyValue = weeklyDue;
  } else if (weeklyLast < weeklyDue) {
    statements.push(
      env.DB.prepare(
        "UPDATE boss_run SET status = 'PLANNED', updated_at = ? WHERE status <> 'PLANNED' AND boss_id IN (SELECT id FROM boss WHERE monthly = 0)",
      ).bind(nowText),
      env.DB.prepare('UPDATE app_setting SET setting_value = ?, updated_at = ? WHERE setting_key = ?')
        .bind(weeklyDue, nowText, WEEKLY_KEY),
    );
    weeklyValue = weeklyDue;
  }

  if (monthlyLast == null) {
    statements.push(env.DB.prepare(
      "INSERT OR IGNORE INTO app_setting (setting_key, setting_value, updated_at) VALUES (?, ?, ?)",
    ).bind(MONTHLY_KEY, monthlyDue, nowText));
    monthlyValue = monthlyDue;
  } else if (monthlyLast < monthlyDue) {
    statements.push(
      env.DB.prepare(
        "UPDATE boss_run SET status = 'PLANNED', updated_at = ? WHERE status <> 'PLANNED' AND boss_id IN (SELECT id FROM boss WHERE monthly = 1)",
      ).bind(nowText),
      env.DB.prepare('UPDATE app_setting SET setting_value = ?, updated_at = ? WHERE setting_key = ?')
        .bind(monthlyDue, nowText, MONTHLY_KEY),
    );
    monthlyValue = monthlyDue;
  }

  if (statements.length) await env.DB.batch(statements);
  return { weekly: weeklyValue, monthly: monthlyValue };
}

export function resetInfoFromMarkers(markers: ResetMarkers, now = new Date()) {
  return {
    lastResetAt: markers.weekly,
    nextResetAt: nextWeeklyReset(now).toISOString(),
    lastMonthlyResetAt: markers.monthly,
    nextMonthlyResetAt: nextMonthlyReset(now).toISOString(),
  };
}

export async function statusResetInfo(env: Env) {
  return resetInfoFromMarkers(await maybeResetStatus(env));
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
