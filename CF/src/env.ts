export interface Env {
  DB: D1Database;
  /** Cloudflare Agent Tracing 的 OTLP 绑定（当前项目没有 agent 入口，仅保留绑定，不伪造埋点）。 */
  OTLP?: unknown;
  GMSR_ADMIN_USER?: string;
  GMSR_ADMIN_PASSWORD?: string;
  GMSR_PLAYER_PASSWORD?: string;
  GMSR_CORS?: string;
  GMSR_LOGIN_MAX_ATTEMPTS?: string;
  GMSR_LOGIN_MAX_ATTEMPTS_PER_IP?: string;
  GMSR_LOGIN_LOCK_MINUTES?: string;
  GMSR_VOICE_ENABLED?: string;
  GMSR_VOICE_API_KEY?: string;
  GMSR_VOICE_API_SECRET?: string;
  GMSR_VOICE_WS_URL?: string;
  GMSR_VOICE_HTTP_BASE?: string;
}
