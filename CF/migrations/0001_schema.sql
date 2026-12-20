-- GMSR BOSS 排班系统 · Cloudflare D1 (SQLite) 结构
-- 与 PostgreSQL 版 V1–V11 对齐；跨表不变量用 SQLite 触发器兜底，应用层同时校验。

CREATE TABLE IF NOT EXISTS app_setting (
  setting_key   TEXT PRIMARY KEY,
  setting_value TEXT,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS player (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  active       INTEGER NOT NULL DEFAULT 1,
  display_name TEXT NOT NULL UNIQUE,
  remark       TEXT,
  sort_order   INTEGER NOT NULL DEFAULT 0,
  qq           TEXT UNIQUE
);

CREATE TABLE IF NOT EXISTS app_user (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  display_name         TEXT NOT NULL UNIQUE,
  enabled              INTEGER NOT NULL DEFAULT 1,
  password_hash        TEXT NOT NULL,
  role                 TEXT NOT NULL DEFAULT 'VIEWER' CHECK (role IN ('ADMIN','EDITOR','VIEWER')),
  username             TEXT NOT NULL UNIQUE,
  player_id            INTEGER REFERENCES player(id) ON DELETE SET NULL,
  must_change_password INTEGER NOT NULL DEFAULT 1,
  can_schedule         INTEGER NOT NULL DEFAULT 1,
  session_version      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS auth_session (
  token_hash      TEXT PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  session_version INTEGER NOT NULL,
  expires_at      TEXT NOT NULL,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_session_user ON auth_session(user_id);

CREATE TABLE IF NOT EXISTS refresh_token (
  token_hash      TEXT PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  session_version INTEGER NOT NULL,
  expires_at      TEXT NOT NULL,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_refresh_token_user ON refresh_token(user_id);

CREATE TABLE IF NOT EXISTS login_attempt (
  attempt_key  TEXT PRIMARY KEY,
  failures     INTEGER NOT NULL DEFAULT 0,
  window_start TEXT NOT NULL,
  locked_until TEXT
);

CREATE TABLE IF NOT EXISTS boss_group (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  name       TEXT NOT NULL UNIQUE,
  note       TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS boss (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  capacity   INTEGER NOT NULL DEFAULT 6 CHECK (capacity >= 1),
  enabled    INTEGER NOT NULL DEFAULT 1,
  name       TEXT NOT NULL,
  note       TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  tier       TEXT NOT NULL DEFAULT 'NONE' CHECK (tier IN ('N','H','C','E','EX','NONE')),
  group_id   INTEGER NOT NULL REFERENCES boss_group(id),
  icon_key   TEXT,
  tiers      TEXT,
  combo_key  TEXT,
  monthly    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_boss_group ON boss(group_id);

CREATE TABLE IF NOT EXISTS boss_run (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  note       TEXT,
  run_index  INTEGER NOT NULL,
  scheduled  TEXT,
  status     TEXT NOT NULL DEFAULT 'PLANNED' CHECK (status IN ('PLANNED','DONE','CANCELED')),
  tier       TEXT NOT NULL DEFAULT 'NONE' CHECK (tier IN ('N','H','C','E','EX','NONE')),
  boss_id    INTEGER NOT NULL REFERENCES boss(id) ON DELETE CASCADE,
  UNIQUE (boss_id, tier, run_index)
);
CREATE INDEX IF NOT EXISTS idx_boss_run_boss ON boss_run(boss_id);

CREATE TABLE IF NOT EXISTS character (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  job        TEXT NOT NULL,
  main_char  INTEGER NOT NULL DEFAULT 0,
  note       TEXT,
  power      INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  player_id  INTEGER NOT NULL REFERENCES player(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_character_player ON character(player_id);

CREATE TABLE IF NOT EXISTS run_member (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  note         TEXT,
  role         TEXT NOT NULL DEFAULT 'MEMBER' CHECK (role IN ('MEMBER','LEADER','SUB')),
  slot_no      INTEGER NOT NULL,
  status       TEXT NOT NULL DEFAULT 'CONFIRMED' CHECK (status IN ('CONFIRMED','TENTATIVE','ABSENT')),
  character_id INTEGER NOT NULL REFERENCES character(id),
  run_id       INTEGER NOT NULL REFERENCES boss_run(id) ON DELETE CASCADE,
  UNIQUE (run_id, character_id),
  UNIQUE (run_id, slot_no)
);
CREATE INDEX IF NOT EXISTS idx_run_member_character ON run_member(character_id);
CREATE INDEX IF NOT EXISTS idx_run_member_run ON run_member(run_id);

CREATE TABLE IF NOT EXISTS guide_note (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL,
  content    TEXT NOT NULL,
  pinned     INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  version    INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_guide_note_deleted ON guide_note(deleted_at);

CREATE TABLE IF NOT EXISTS note_attachment (
  id           TEXT PRIMARY KEY,
  note_id      INTEGER REFERENCES guide_note(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  storage_key  TEXT NOT NULL,
  size         INTEGER NOT NULL,
  media_type   TEXT NOT NULL,
  uploaded_by  INTEGER,
  created_at   TEXT NOT NULL,
  retired      INTEGER NOT NULL DEFAULT 0,
  chunk_count  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_note_attachment_note ON note_attachment(note_id);
CREATE INDEX IF NOT EXISTS idx_note_attachment_staged ON note_attachment(created_at);

-- 附件二进制分块存 D1，单块 512 KiB，避免超过 D1 单行/单条语句大小限制。
CREATE TABLE IF NOT EXISTS note_blob (
  attachment_id TEXT NOT NULL REFERENCES note_attachment(id) ON DELETE CASCADE,
  chunk_no      INTEGER NOT NULL,
  data          BLOB NOT NULL,
  PRIMARY KEY (attachment_id, chunk_no)
);

CREATE TABLE IF NOT EXISTS note_draft (
  id             TEXT PRIMARY KEY,
  owner_id       INTEGER NOT NULL,
  note_id        INTEGER,
  source_version INTEGER,
  version        INTEGER NOT NULL DEFAULT 0,
  title          TEXT NOT NULL DEFAULT '',
  content        TEXT NOT NULL DEFAULT '',
  pinned         INTEGER NOT NULL DEFAULT 0,
  updated_at     TEXT NOT NULL,
  deleted_at     TEXT,
  completed      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_note_draft_owner ON note_draft(owner_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_note_draft_deleted ON note_draft(deleted_at);

CREATE TABLE IF NOT EXISTS note_draft_attachment (
  draft_id      TEXT NOT NULL REFERENCES note_draft(id) ON DELETE CASCADE,
  attachment_id TEXT NOT NULL REFERENCES note_attachment(id) ON DELETE CASCADE,
  PRIMARY KEY (draft_id, attachment_id)
);
CREATE INDEX IF NOT EXISTS idx_note_draft_attachment_file ON note_draft_attachment(attachment_id);

-- ============================================================================
-- 不变量触发器（对应 PostgreSQL V2–V6 的应用层 + 数据库层双保险）
-- ============================================================================

CREATE TRIGGER IF NOT EXISTS trg_run_member_insert
BEFORE INSERT ON run_member
BEGIN
  SELECT RAISE(ABORT, '这趟车已满，不能再加席位')
  WHERE (SELECT COUNT(*) FROM run_member WHERE run_id = NEW.run_id) >=
        (SELECT b.capacity FROM boss_run r JOIN boss b ON b.id = r.boss_id WHERE r.id = NEW.run_id);

  SELECT RAISE(ABORT, '同一趟车里一个群友只能上一个角色')
  WHERE EXISTS (
    SELECT 1 FROM run_member m JOIN character c ON c.id = m.character_id
    WHERE m.run_id = NEW.run_id
      AND c.player_id = (SELECT player_id FROM character WHERE id = NEW.character_id)
  );

  SELECT RAISE(ABORT, '同一角色在同一 BOSS 同一难度下只能排一趟')
  WHERE EXISTS (
    SELECT 1 FROM run_member m JOIN boss_run r ON r.id = m.run_id
    WHERE m.character_id = NEW.character_id
      AND r.boss_id = (SELECT boss_id FROM boss_run WHERE id = NEW.run_id)
      AND r.tier = (SELECT tier FROM boss_run WHERE id = NEW.run_id)
  );
END;

CREATE TRIGGER IF NOT EXISTS trg_run_member_update
BEFORE UPDATE ON run_member
BEGIN
  SELECT RAISE(ABORT, '这趟车已满，不能再加席位')
  WHERE (SELECT COUNT(*) FROM run_member WHERE run_id = NEW.run_id AND id <> NEW.id) >=
        (SELECT b.capacity FROM boss_run r JOIN boss b ON b.id = r.boss_id WHERE r.id = NEW.run_id);

  SELECT RAISE(ABORT, '同一趟车里一个群友只能上一个角色')
  WHERE EXISTS (
    SELECT 1 FROM run_member m JOIN character c ON c.id = m.character_id
    WHERE m.run_id = NEW.run_id AND m.id <> NEW.id
      AND c.player_id = (SELECT player_id FROM character WHERE id = NEW.character_id)
  );

  SELECT RAISE(ABORT, '同一角色在同一 BOSS 同一难度下只能排一趟')
  WHERE EXISTS (
    SELECT 1 FROM run_member m JOIN boss_run r ON r.id = m.run_id
    WHERE m.character_id = NEW.character_id AND m.id <> NEW.id
      AND r.boss_id = (SELECT boss_id FROM boss_run WHERE id = NEW.run_id)
      AND r.tier = (SELECT tier FROM boss_run WHERE id = NEW.run_id)
  );
END;

CREATE TRIGGER IF NOT EXISTS trg_boss_capacity_update
BEFORE UPDATE OF capacity ON boss
WHEN NEW.capacity < OLD.capacity
BEGIN
  SELECT RAISE(ABORT, '容量不能调小：已有车次的席位数超过新容量')
  WHERE EXISTS (
    SELECT 1 FROM boss_run r
    WHERE r.boss_id = NEW.id
      AND (SELECT COUNT(*) FROM run_member m WHERE m.run_id = r.id) > NEW.capacity
  );
END;

CREATE TRIGGER IF NOT EXISTS trg_run_rebind_capacity
BEFORE UPDATE OF boss_id ON boss_run
WHEN NEW.boss_id <> OLD.boss_id
BEGIN
  SELECT RAISE(ABORT, '无法把这趟车改到容量不足的 BOSS：车上有席位超过新容量')
  WHERE (SELECT COUNT(*) FROM run_member m WHERE m.run_id = NEW.id) >
        (SELECT capacity FROM boss WHERE id = NEW.boss_id);
END;

CREATE TRIGGER IF NOT EXISTS trg_run_seat_update
BEFORE UPDATE OF boss_id, tier ON boss_run
WHEN NEW.boss_id <> OLD.boss_id OR NEW.tier <> OLD.tier
BEGIN
  SELECT RAISE(ABORT, '同一角色在同一 BOSS 同一难度下只能排一趟')
  WHERE EXISTS (
    SELECT 1
    FROM run_member m
    JOIN run_member m2 ON m2.character_id = m.character_id AND m2.id <> m.id
    JOIN boss_run r2 ON r2.id = m2.run_id
    WHERE m.run_id = NEW.id
      AND r2.boss_id = NEW.boss_id
      AND r2.tier = NEW.tier
  );
END;

CREATE TRIGGER IF NOT EXISTS trg_character_owner_update
BEFORE UPDATE OF player_id ON character
WHEN NEW.player_id <> OLD.player_id
BEGIN
  SELECT RAISE(ABORT, '不能把角色改到这个群友名下：所在车次里已经有他的另一个角色了')
  WHERE EXISTS (
    SELECT 1
    FROM run_member m
    JOIN run_member m2 ON m2.run_id = m.run_id AND m2.id <> m.id
    JOIN character c2 ON c2.id = m2.character_id
    WHERE m.character_id = NEW.id
      AND c2.player_id = NEW.player_id
  );
END;

CREATE TRIGGER IF NOT EXISTS trg_enforce_must_change_password
BEFORE UPDATE OF must_change_password, password_hash ON app_user
WHEN OLD.must_change_password = 1
  AND NEW.must_change_password = 0
  AND NEW.password_hash = OLD.password_hash
BEGIN
  SELECT RAISE(ABORT, '该账号处于「待本人设置密码」状态，必须同时更新密码才能解除');
END;
