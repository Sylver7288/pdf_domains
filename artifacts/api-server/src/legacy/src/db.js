import Database from 'better-sqlite3';
import { config } from './config.js';
import { ensureDir } from './lib/util.js';

ensureDir(config.dataDir);
ensureDir(config.tmpDir);
ensureDir(config.outputDir);

export const db = new Database(config.dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');
db.pragma('synchronous = NORMAL');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  name              TEXT    NOT NULL,
  email             TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  password_hash     TEXT    NOT NULL,
  role              TEXT    NOT NULL DEFAULT 'user'   CHECK (role IN ('user','admin')),
  plan              TEXT    NOT NULL DEFAULT 'free'   CHECK (plan IN ('free','pro')),
  plan_activated_at INTEGER,
  status            TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  token_version     INTEGER NOT NULL DEFAULT 0,
  email_verified    INTEGER NOT NULL DEFAULT 1,
  carried_pdf       INTEGER NOT NULL DEFAULT 0,
  carried_ai        INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL,
  last_login_at     INTEGER
);

-- Remembers how much free allowance an email address had used when its account was deleted,
-- so deleting and re-registering is not a way to get a fresh allowance. Only a hash is kept.
CREATE TABLE IF NOT EXISTS usage_tombstones (
  email_hash TEXT PRIMARY KEY,
  pdf_used   INTEGER NOT NULL DEFAULT 0,
  ai_used    INTEGER NOT NULL DEFAULT 0,
  deleted_at INTEGER NOT NULL
);

-- Single-use links sent by email (confirm address, reset password). Only a hash of the token is stored.
CREATE TABLE IF NOT EXISTS email_tokens (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT    NOT NULL CHECK (kind IN ('verify','reset')),
  token_hash TEXT    NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_email_tokens_user ON email_tokens(user_id, kind);

-- Sessions that were signed out before their token expired.
CREATE TABLE IF NOT EXISTS revoked_tokens (
  jti        TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS operations (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind         TEXT    NOT NULL CHECK (kind IN ('pdf','ai')),
  tool         TEXT    NOT NULL,
  status       TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','success','failed')),
  counted      INTEGER NOT NULL DEFAULT 1,
  input_name   TEXT,
  input_bytes  INTEGER,
  output_name  TEXT,
  output_path  TEXT,
  output_bytes INTEGER,
  output_mime  TEXT,
  meta         TEXT,
  result       TEXT,
  error        TEXT,
  created_at   INTEGER NOT NULL,
  completed_at INTEGER,
  expires_at   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_ops_user_created ON operations(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ops_user_kind    ON operations(user_id, kind, counted);
CREATE INDEX IF NOT EXISTS idx_ops_created      ON operations(created_at);

CREATE TABLE IF NOT EXISTS documents (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT    NOT NULL,
  size        INTEGER NOT NULL,
  pages       INTEGER NOT NULL,
  char_count  INTEGER NOT NULL,
  page_texts  TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_docs_user ON documents(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS chat_messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id)     ON DELETE CASCADE,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  role        TEXT    NOT NULL CHECK (role IN ('user','model')),
  content     TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_doc ON chat_messages(document_id, id);

CREATE TABLE IF NOT EXISTS payments (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id              INTEGER REFERENCES users(id) ON DELETE SET NULL,
  user_email           TEXT,
  razorpay_order_id    TEXT    NOT NULL UNIQUE,
  razorpay_payment_id  TEXT,
  amount               INTEGER NOT NULL,
  currency             TEXT    NOT NULL DEFAULT 'INR',
  status               TEXT    NOT NULL DEFAULT 'created' CHECK (status IN ('created','paid','failed')),
  verified_via         TEXT,
  created_at           INTEGER NOT NULL,
  paid_at              INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pay_payment_id ON payments(razorpay_payment_id) WHERE razorpay_payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pay_user   ON payments(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pay_status ON payments(status, created_at DESC);

CREATE TABLE IF NOT EXISTS activity (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type       TEXT    NOT NULL,
  detail     TEXT,
  ip         TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activity_user ON activity(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_logs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id       INTEGER,
  admin_email    TEXT,
  action         TEXT NOT NULL,
  target_user_id INTEGER,
  details        TEXT,
  created_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_logs ON admin_logs(created_at DESC);

-- Domain monitor: each user's domains and when their registration runs out.
-- expires_on is a calendar date (YYYY-MM-DD, UTC). manual = 1 means the date was typed in and is never looked up.
CREATE TABLE IF NOT EXISTS domains (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name            TEXT    NOT NULL,
  label           TEXT,
  notes           TEXT,
  expires_on      TEXT,
  manual          INTEGER NOT NULL DEFAULT 0,
  registrar       TEXT,
  registry_status TEXT,
  last_checked_at INTEGER,
  last_error      TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  UNIQUE (user_id, name)
);
CREATE INDEX IF NOT EXISTS idx_domains_user    ON domains(user_id, expires_on);
CREATE INDEX IF NOT EXISTS idx_domains_checked ON domains(last_checked_at);

-- Every alert sent, so the same reminder is never sent twice (even after a restart).
-- threshold is the reminder day (60, 30, 7...) for expiry alerts and -1 for renewals.
CREATE TABLE IF NOT EXISTS domain_alerts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  domain_id   INTEGER NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id)   ON DELETE CASCADE,
  kind        TEXT    NOT NULL CHECK (kind IN ('expiry','renewal')),
  expires_on  TEXT    NOT NULL,
  threshold   INTEGER NOT NULL,
  days_left   INTEGER,
  channels    TEXT,
  created_at  INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_domain_alert_once ON domain_alerts(domain_id, kind, expires_on, threshold);
CREATE INDEX IF NOT EXISTS idx_domain_alerts_user ON domain_alerts(user_id, created_at DESC);

-- How each user wants to be told. The Telegram bot token is never sent back to the browser.
CREATE TABLE IF NOT EXISTS domain_alert_settings (
  user_id           INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email_enabled     INTEGER NOT NULL DEFAULT 1,
  telegram_enabled  INTEGER NOT NULL DEFAULT 0,
  telegram_token    TEXT,
  telegram_chat_id  TEXT,
  thresholds        TEXT    NOT NULL DEFAULT '[60,30,18,14,7,3,1,0]',
  last_delivery_error TEXT,
  last_delivery_at  INTEGER,
  updated_at        INTEGER NOT NULL
);

-- Domain failover is separate from registration-expiry monitoring. Public slugs
-- are globally unique so a resolver can never select another account's group.
CREATE TABLE IF NOT EXISTS rotation_groups (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name              TEXT    NOT NULL,
  slug              TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  strategy          TEXT    NOT NULL DEFAULT 'round_robin' CHECK (strategy IN ('round_robin','priority')),
  enabled           INTEGER NOT NULL DEFAULT 1,
  active_target_id  INTEGER,
  cursor            INTEGER NOT NULL DEFAULT 0,
  last_checked_at   INTEGER,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rotation_groups_user ON rotation_groups(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rotation_groups_due ON rotation_groups(enabled, last_checked_at);

CREATE TABLE IF NOT EXISTS rotation_targets (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id          INTEGER NOT NULL REFERENCES rotation_groups(id) ON DELETE CASCADE,
  url               TEXT    NOT NULL,
  label             TEXT    NOT NULL,
  priority          INTEGER NOT NULL DEFAULT 1,
  enabled           INTEGER NOT NULL DEFAULT 1,
  health            TEXT    NOT NULL DEFAULT 'unknown' CHECK (health IN ('unknown','healthy','unhealthy')),
  destination_version INTEGER NOT NULL DEFAULT 0,
  http_status       INTEGER,
  response_time_ms  INTEGER,
  last_checked_at   INTEGER,
  last_error        TEXT,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  UNIQUE (group_id, url)
);
CREATE INDEX IF NOT EXISTS idx_rotation_targets_group ON rotation_targets(group_id, enabled, priority, id);

CREATE TABLE IF NOT EXISTS rotation_checks (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id          INTEGER NOT NULL REFERENCES rotation_groups(id) ON DELETE CASCADE,
  target_id         INTEGER NOT NULL REFERENCES rotation_targets(id) ON DELETE CASCADE,
  user_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_url        TEXT    NOT NULL,
  health            TEXT    NOT NULL CHECK (health IN ('unknown','healthy','unhealthy')),
  http_status       INTEGER,
  response_time_ms  INTEGER,
  error             TEXT,
  checked_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rotation_checks_group ON rotation_checks(group_id, checked_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_rotation_checks_user ON rotation_checks(user_id, checked_at DESC);
`);

// Databases created by an earlier version get the new column. Existing accounts count as verified.
db.exec(`
CREATE TABLE IF NOT EXISTS telegram_report_receivers (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0,
  token_cipher TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  bot_id TEXT NOT NULL UNIQUE,
  bot_name TEXT,
  source_group_id TEXT NOT NULL,
  sender_ids TEXT NOT NULL DEFAULT '[]',
  update_offset INTEGER NOT NULL DEFAULT 0,
  revision TEXT NOT NULL,
  last_polled_at INTEGER,
  last_error TEXT
);
CREATE TABLE IF NOT EXISTS telegram_block_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  domain TEXT NOT NULL,
  reason TEXT NOT NULL,
  country TEXT,
  source_group_id TEXT NOT NULL,
  message_id INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  matched_groups TEXT NOT NULL DEFAULT '[]',
  alert_status TEXT NOT NULL DEFAULT 'pending',
  UNIQUE(user_id, source_group_id, message_id)
);
CREATE INDEX IF NOT EXISTS idx_telegram_reports_owner ON telegram_block_reports(user_id, id DESC);
`);

for (const [table, columns] of [
  ['telegram_report_receivers', [
    ['automatic_rotation', 'INTEGER NOT NULL DEFAULT 0'],
    ['auto_block_legacy', 'INTEGER NOT NULL DEFAULT 0'],
    ['webhook_enabled', 'INTEGER NOT NULL DEFAULT 0'],
    ['webhook_secret_hash', 'TEXT'],
    ['webhook_secret_cipher', 'TEXT'],
    ['notify_on_recovery', 'INTEGER NOT NULL DEFAULT 1'],
    ['notify_on_blocked', 'INTEGER NOT NULL DEFAULT 1'],
    ['alerts_baselined', 'INTEGER NOT NULL DEFAULT 0'],
  ]],
  ['telegram_block_reports', [['page_url', 'TEXT'], ['page_status', 'TEXT'], ['action', "TEXT NOT NULL DEFAULT 'reported_only'"]]],
  ['rotation_targets', [['telegram_unavailable', 'INTEGER NOT NULL DEFAULT 0'], ['telegram_reason', 'TEXT'], ['telegram_reported_at', 'INTEGER']]],
]) {
  const existing = db.prepare(`PRAGMA table_info(${table})`).all();
  for (const [column, type] of columns) {
    if (!existing.some((item) => item.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
}

db.exec(`
CREATE TABLE IF NOT EXISTS telegram_webhook_logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chat_id    TEXT,
  event_type TEXT    NOT NULL,
  domain     TEXT,
  summary    TEXT    NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tg_webhook_logs_user ON telegram_webhook_logs(user_id, id DESC);

CREATE TABLE IF NOT EXISTS global_fallback_targets (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  url              TEXT    NOT NULL,
  label            TEXT    NOT NULL,
  enabled          INTEGER NOT NULL DEFAULT 1,
  health           TEXT    NOT NULL DEFAULT 'unknown' CHECK (health IN ('unknown','healthy','unhealthy')),
  http_status      INTEGER,
  response_time_ms INTEGER,
  last_checked_at  INTEGER,
  last_error       TEXT,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  UNIQUE (user_id, url)
);
CREATE INDEX IF NOT EXISTS idx_global_fallback_user ON global_fallback_targets(user_id, id);

CREATE TABLE IF NOT EXISTS rotation_target_stats (
  group_id      INTEGER NOT NULL REFERENCES rotation_groups(id) ON DELETE CASCADE,
  target_url    TEXT    NOT NULL,
  hits          INTEGER NOT NULL DEFAULT 0,
  blocks        INTEGER NOT NULL DEFAULT 0,
  last_hit_at   INTEGER,
  last_block_at INTEGER,
  PRIMARY KEY (group_id, target_url)
);
`);

if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'email_verified')) {
  db.exec('ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 1');
}

// Keep existing SQLite data; revisions invalidate checks across destination edits.
if (!db.prepare('PRAGMA table_info(rotation_groups)').all().some((c) => c.name === 'entry_domain')) {
  db.exec('ALTER TABLE rotation_groups ADD COLUMN entry_domain TEXT');
}

// Older groups keep their empty selection; never choose locations for an owner.
if (!db.prepare('PRAGMA table_info(rotation_groups)').all().some((c) => c.name === 'monitoring_countries')) {
  db.exec("ALTER TABLE rotation_groups ADD COLUMN monitoring_countries TEXT NOT NULL DEFAULT '[]'");
}

// Draft domains remain unclaimed. Only successful ownership verification reserves
// a hostname, atomically across all accounts; old databases start unverified.
for (const [column, type] of [
  ['entry_domain_token', 'TEXT'],
  ['entry_domain_expires_at', 'INTEGER'],
  ['entry_domain_verified_at', 'INTEGER'],
]) {
  if (!db.prepare('PRAGMA table_info(rotation_groups)').all().some((c) => c.name === column)) {
    db.exec(`ALTER TABLE rotation_groups ADD COLUMN ${column} ${type}`);
  }
}
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_rotation_verified_host
  ON rotation_groups(entry_domain COLLATE NOCASE)
  WHERE entry_domain_verified_at IS NOT NULL AND entry_domain IS NOT NULL`);

if (!db.prepare('PRAGMA table_info(rotation_targets)').all().some((c) => c.name === 'destination_version')) {
  db.exec('ALTER TABLE rotation_targets ADD COLUMN destination_version INTEGER NOT NULL DEFAULT 0');
}

/** Run a function in an IMMEDIATE transaction so check-then-write sequences are atomic. */
export function tx(fn) {
  return db.transaction(fn).immediate();
}

export function logActivity(userId, type, detail = null, ip = null) {
  db.prepare('INSERT INTO activity (user_id, type, detail, ip, created_at) VALUES (?,?,?,?,?)').run(
    userId, type, detail, ip, Date.now(),
  );
}

export function logAdmin(admin, action, targetUserId = null, details = null) {
  db.prepare('INSERT INTO admin_logs (admin_id, admin_email, action, target_user_id, details, created_at) VALUES (?,?,?,?,?,?)').run(
    admin?.id ?? null, admin?.email ?? null, action, targetUserId, details ? JSON.stringify(details) : null, Date.now(),
  );
}
