import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'

export type Db = Database.Database

const SCHEMA = `
CREATE TABLE IF NOT EXISTS account_ref (
  credential_id   TEXT PRIMARY KEY,
  integration_id  TEXT NOT NULL,
  label           TEXT NOT NULL,
  credential_type TEXT NOT NULL,
  active          INTEGER NOT NULL DEFAULT 0,
  first_seen_at   INTEGER NOT NULL,
  last_seen_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS quota_snapshot (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  credential_id   TEXT NOT NULL,
  integration_id  TEXT NOT NULL,
  fetched_at      INTEGER NOT NULL,
  source          TEXT NOT NULL,
  status          TEXT NOT NULL,
  meters_json     TEXT NOT NULL,
  budgets_json    TEXT,
  raw_json        TEXT,
  error           TEXT
);
CREATE INDEX IF NOT EXISTS idx_snapshot_cred_time ON quota_snapshot(credential_id, fetched_at);

CREATE TABLE IF NOT EXISTS quota_hourly (
  credential_id TEXT NOT NULL,
  meter_key     TEXT NOT NULL,
  hour_start    INTEGER NOT NULL,
  min_percent   REAL,
  avg_percent   REAL,
  max_percent   REAL,
  last_status   TEXT NOT NULL,
  PRIMARY KEY (credential_id, meter_key, hour_start)
);

CREATE TABLE IF NOT EXISTS alert_rule (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  credential_id  TEXT,
  meter_key      TEXT NOT NULL,
  threshold      REAL NOT NULL,
  severity       TEXT NOT NULL DEFAULT 'warning',
  enabled        INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS alert_event (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id        INTEGER NOT NULL,
  credential_id  TEXT NOT NULL,
  meter_key      TEXT NOT NULL,
  triggered_at   INTEGER NOT NULL,
  window_key     TEXT NOT NULL,
  value          REAL,
  reset_at       INTEGER,
  source         TEXT NOT NULL DEFAULT '',
  UNIQUE(rule_id, credential_id, meter_key, window_key)
);

CREATE TABLE IF NOT EXISTS poll_state (
  adapter_id      TEXT PRIMARY KEY,
  last_success_at INTEGER,
  last_error      TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS setting (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS account_meta (
  credential_id   TEXT PRIMARY KEY,
  key_id          TEXT,
  key_prefix      TEXT,
  credential_kind TEXT,
  identity        TEXT,
  workspace_id    TEXT,
  workspace_name  TEXT,
  effective_role  TEXT,
  permissions     TEXT,
  scopes_json     TEXT NOT NULL DEFAULT '[]',
  expires_at      INTEGER,
  source          TEXT NOT NULL DEFAULT 'file',
  last_error      TEXT,
  updated_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS notification_delivery (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id      TEXT NOT NULL,
  channel_name    TEXT NOT NULL,
  channel_type    TEXT NOT NULL,
  kind            TEXT NOT NULL,
  event_id        INTEGER,
  status          TEXT NOT NULL,
  error           TEXT,
  summary         TEXT NOT NULL DEFAULT '',
  attempted_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_delivery_channel_time ON notification_delivery(channel_id, attempted_at DESC);
CREATE INDEX IF NOT EXISTS idx_delivery_time ON notification_delivery(attempted_at DESC);
`

export function openDb(dbPath: string): Db {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  const db = new Database(dbPath)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.exec(SCHEMA)
  return db
}

export function tableNames(db: Db): string[] {
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]
  return rows.map((r) => r.name)
}
