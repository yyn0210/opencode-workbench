import type {
  AccountMeta,
  AccountRef,
  AlertEventRecord,
  AlertRule,
  AlertRuleInput,
  BudgetInfo,
  CredentialType,
  NotificationChannelType,
  NotificationDeliveryKind,
  NotificationDeliveryRecord,
  NotificationDeliveryStatus,
  PollState,
  QuotaMeter,
  QuotaSnapshot,
  QuotaSource,
  QuotaStatus,
  WorkbenchSettings,
} from '../core/types'
import { meterStatus } from '../core/status'
import type { Db } from './db'

interface SnapshotRow {
  id: number
  credential_id: string
  integration_id: string
  fetched_at: number
  source: string
  status: string
  meters_json: string
  budgets_json: string | null
  raw_json: string | null
  error: string | null
}

interface AlertEventRow {
  id: number
  rule_id: number
  credential_id: string
  meter_key: string
  triggered_at: number
  window_key: string
  value: number | null
  reset_at: number | null
  source: string | null
  severity: string | null
  threshold: number | null
  integration_id: string | null
  label: string | null
}

interface NotificationDeliveryRow {
  id: number
  channel_id: string
  channel_name: string
  channel_type: string
  kind: string
  event_id: number | null
  status: string
  error: string | null
  summary: string
  attempted_at: number
}

export interface CleanupResult {
  snapshotsDeleted: number
  rawCleared: number
  hourlyDeleted: number
}

export class Repository {
  constructor(
    private readonly db: Db,
    private readonly defaults: { pollIntervalMs: number } = { pollIntervalMs: 45000 },
  ) {}

  ensureDefaults(): void {
    const defaults: WorkbenchSettings = {
      pollIntervalMs: this.defaults.pollIntervalMs,
      notifyEnabled: true,
      debugRawSnapshots: false,
    }
    const insertSetting = this.db.prepare('INSERT OR IGNORE INTO setting (key, value) VALUES (?, ?)')
    insertSetting.run('poll_interval_ms', JSON.stringify(defaults.pollIntervalMs))
    insertSetting.run('notify_enabled', JSON.stringify(defaults.notifyEnabled))
    insertSetting.run('debug_raw_snapshots', JSON.stringify(defaults.debugRawSnapshots))
    const ruleCount = (this.db.prepare('SELECT COUNT(*) AS n FROM alert_rule').get() as { n: number }).n
    if (ruleCount === 0) {
      const insertRule = this.db.prepare('INSERT INTO alert_rule (credential_id, meter_key, threshold, severity, enabled) VALUES (NULL, ?, ?, ?, 1)')
      insertRule.run('*', 80, 'warning')
      insertRule.run('*', 95, 'critical')
    }
  }

  private readSetting<T>(key: string, fallback: T): T {
    const row = this.db.prepare('SELECT value FROM setting WHERE key = ?').get(key) as { value: string } | undefined
    if (!row) return fallback
    try {
      return JSON.parse(row.value) as T
    } catch {
      return fallback
    }
  }

  private writeSetting(key: string, value: unknown): void {
    this.db
      .prepare('INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(value))
  }

  getSettings(): WorkbenchSettings {
    return {
      pollIntervalMs: this.readSetting('poll_interval_ms', this.defaults.pollIntervalMs),
      notifyEnabled: this.readSetting('notify_enabled', true),
      debugRawSnapshots: this.readSetting('debug_raw_snapshots', false),
    }
  }

  setSettings(partial: Partial<WorkbenchSettings>): WorkbenchSettings {
    if (partial.pollIntervalMs !== undefined) this.writeSetting('poll_interval_ms', partial.pollIntervalMs)
    if (partial.notifyEnabled !== undefined) this.writeSetting('notify_enabled', partial.notifyEnabled)
    if (partial.debugRawSnapshots !== undefined) this.writeSetting('debug_raw_snapshots', partial.debugRawSnapshots)
    return this.getSettings()
  }

  // ---------- accounts ----------

  upsertAccounts(accounts: Omit<AccountRef, 'firstSeenAt' | 'lastSeenAt'>[], now: number): AccountRef[] {
    const getExisting = this.db.prepare('SELECT first_seen_at FROM account_ref WHERE credential_id = ?')
    const upsert = this.db.prepare(`
      INSERT INTO account_ref (credential_id, integration_id, label, credential_type, active, first_seen_at, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(credential_id) DO UPDATE SET
        integration_id = excluded.integration_id,
        label = excluded.label,
        credential_type = excluded.credential_type,
        active = excluded.active,
        last_seen_at = excluded.last_seen_at
    `)
    const tx = this.db.transaction(() => {
      const keep = new Set<string>()
      for (const a of accounts) {
        keep.add(a.credentialId)
        const existing = getExisting.get(a.credentialId) as { first_seen_at: number } | undefined
        upsert.run(a.credentialId, a.integrationId, a.label, a.credentialType, a.active ? 1 : 0, existing?.first_seen_at ?? now, now)
      }
      if (keep.size === 0) {
        this.db.prepare('DELETE FROM account_ref').run()
      } else {
        const placeholders = [...keep].map(() => '?').join(',')
        this.db.prepare(`DELETE FROM account_ref WHERE credential_id NOT IN (${placeholders})`).run(...keep)
      }
    })
    tx()
    return this.listAccounts()
  }

  listAccounts(): AccountRef[] {
    const rows = this.db
      .prepare('SELECT credential_id, integration_id, label, credential_type, active, first_seen_at, last_seen_at FROM account_ref ORDER BY integration_id ASC, label ASC, credential_id ASC')
      .all() as {
      credential_id: string
      integration_id: string
      label: string
      credential_type: string
      active: number
      first_seen_at: number
      last_seen_at: number
    }[]
    return rows.map((r) => this.toAccount(r))
  }

  private toAccount(r: {
    credential_id: string
    integration_id: string
    label: string
    credential_type: string
    active: number
    first_seen_at: number
    last_seen_at: number
  }): AccountRef {
    const type = (['key', 'oauth', 'environment', 'external'].includes(r.credential_type) ? r.credential_type : 'unknown') as CredentialType
    return {
      credentialId: r.credential_id,
      integrationId: r.integration_id,
      label: r.label,
      credentialType: type,
      active: r.active === 1,
      firstSeenAt: r.first_seen_at,
      lastSeenAt: r.last_seen_at,
      readonly: type === 'environment',
    }
  }

  getAccount(credentialId: string): AccountRef | null {
    const r = this.db
      .prepare('SELECT credential_id, integration_id, label, credential_type, active, first_seen_at, last_seen_at FROM account_ref WHERE credential_id = ?')
      .get(credentialId) as
      | {
          credential_id: string
          integration_id: string
          label: string
          credential_type: string
          active: number
          first_seen_at: number
          last_seen_at: number
        }
      | undefined
    return r ? this.toAccount(r) : null
  }

  deleteAccount(credentialId: string): void {
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM account_ref WHERE credential_id = ?').run(credentialId)
      this.db.prepare('DELETE FROM account_meta WHERE credential_id = ?').run(credentialId)
    })
    tx()
  }

  // ---------- account metadata (Console API key mode) ----------

  upsertAccountMeta(meta: AccountMeta): void {
    this.db
      .prepare(
        `INSERT INTO account_meta
          (credential_id, key_id, key_prefix, credential_kind, identity, workspace_id, workspace_name, effective_role, permissions, scopes_json, expires_at, source, last_error, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(credential_id) DO UPDATE SET
           key_id = excluded.key_id,
           key_prefix = excluded.key_prefix,
           credential_kind = excluded.credential_kind,
           identity = excluded.identity,
           workspace_id = excluded.workspace_id,
           workspace_name = excluded.workspace_name,
           effective_role = excluded.effective_role,
           permissions = excluded.permissions,
           scopes_json = excluded.scopes_json,
           expires_at = excluded.expires_at,
           source = excluded.source,
           last_error = excluded.last_error,
           updated_at = excluded.updated_at`,
      )
      .run(
        meta.credentialId,
        meta.keyId,
        meta.keyPrefix,
        meta.credentialKind,
        meta.identity,
        meta.workspaceId,
        meta.workspaceName,
        meta.effectiveRole,
        meta.permissions,
        JSON.stringify(meta.scopes ?? []),
        meta.expiresAt,
        meta.source,
        meta.lastError,
        meta.updatedAt,
      )
  }

  listAccountMeta(): Map<string, AccountMeta> {
    const rows = this.db
      .prepare(
        `SELECT credential_id, key_id, key_prefix, credential_kind, identity, workspace_id, workspace_name,
                effective_role, permissions, scopes_json, expires_at, source, last_error, updated_at
         FROM account_meta`,
      )
      .all() as {
      credential_id: string
      key_id: string | null
      key_prefix: string | null
      credential_kind: string | null
      identity: string | null
      workspace_id: string | null
      workspace_name: string | null
      effective_role: string | null
      permissions: string | null
      scopes_json: string
      expires_at: number | null
      source: string
      last_error: string | null
      updated_at: number
    }[]
    const map = new Map<string, AccountMeta>()
    for (const r of rows) {
      let scopes: string[] = []
      try {
        const parsed = JSON.parse(r.scopes_json)
        if (Array.isArray(parsed)) scopes = parsed.filter((s): s is string => typeof s === 'string')
      } catch {
        scopes = []
      }
      map.set(r.credential_id, {
        credentialId: r.credential_id,
        keyId: r.key_id,
        keyPrefix: r.key_prefix,
        credentialKind: r.credential_kind,
        identity: r.identity,
        workspaceId: r.workspace_id,
        workspaceName: r.workspace_name,
        effectiveRole: r.effective_role,
        permissions: r.permissions,
        scopes,
        expiresAt: r.expires_at,
        source: r.source === 'env' ? 'env' : 'file',
        lastError: r.last_error,
        updatedAt: r.updated_at,
      })
    }
    return map
  }

  deleteAccountMeta(credentialId: string): void {
    this.db.prepare('DELETE FROM account_meta WHERE credential_id = ?').run(credentialId)
  }

  // ---------- snapshots ----------

  insertSnapshot(
    snapshot: QuotaSnapshot,
    options: { debugRaw?: boolean; rawJson?: string | null } = {},
  ): { id: number; snapshot: QuotaSnapshot } {
    const rawAllowed = Boolean(options.debugRaw || snapshot.error)
    const rawJson = rawAllowed
      ? options.rawJson ?? JSON.stringify({ meters: snapshot.meters, budgets: snapshot.budgets, error: snapshot.error })
      : null
    const insert = this.db.prepare(`
      INSERT INTO quota_snapshot (credential_id, integration_id, fetched_at, source, status, meters_json, budgets_json, raw_json, error)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    const id = Number(
      insert.run(
        snapshot.credentialId,
        snapshot.integrationId,
        snapshot.fetchedAt,
        snapshot.source,
        snapshot.status,
        JSON.stringify(snapshot.meters),
        JSON.stringify(snapshot.budgets),
        rawJson,
        snapshot.error ?? null,
      ).lastInsertRowid,
    )
    this.rebuildHourly(snapshot.credentialId, Math.floor(snapshot.fetchedAt / 3600000) * 3600000)
    return { id, snapshot }
  }

  private rebuildHourly(credentialId: string, hourStart: number): void {
    const rows = this.db
      .prepare('SELECT fetched_at, meters_json FROM quota_snapshot WHERE credential_id = ? AND fetched_at >= ? AND fetched_at < ? ORDER BY fetched_at ASC, id ASC')
      .all(credentialId, hourStart, hourStart + 3600000) as { fetched_at: number; meters_json: string }[]
    const agg = new Map<string, { min: number; max: number; sum: number; count: number; lastStatus: QuotaStatus; lastAt: number }>()
    for (const row of rows) {
      let meters: QuotaMeter[] = []
      try {
        meters = JSON.parse(row.meters_json) as QuotaMeter[]
      } catch {
        continue
      }
      for (const meter of meters) {
        if (typeof meter.percent !== 'number' || !Number.isFinite(meter.percent)) continue
        const cur = agg.get(meter.key) ?? {
          min: Number.POSITIVE_INFINITY,
          max: Number.NEGATIVE_INFINITY,
          sum: 0,
          count: 0,
          lastStatus: 'unknown' as QuotaStatus,
          lastAt: -1,
        }
        cur.min = Math.min(cur.min, meter.percent)
        cur.max = Math.max(cur.max, meter.percent)
        cur.sum += meter.percent
        cur.count += 1
        if (row.fetched_at >= cur.lastAt) {
          cur.lastAt = row.fetched_at
          cur.lastStatus = meterStatus(meter)
        }
        agg.set(meter.key, cur)
      }
    }
    const del = this.db.prepare('DELETE FROM quota_hourly WHERE credential_id = ? AND hour_start = ?')
    const ins = this.db.prepare(
      'INSERT INTO quota_hourly (credential_id, meter_key, hour_start, min_percent, avg_percent, max_percent, last_status) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    const tx = this.db.transaction(() => {
      del.run(credentialId, hourStart)
      for (const [meterKey, a] of agg) {
        ins.run(credentialId, meterKey, hourStart, a.min, a.sum / a.count, a.max, a.lastStatus)
      }
    })
    tx()
  }

  getLatestSnapshot(credentialId: string): QuotaSnapshot | null {
    const row = this.db
      .prepare('SELECT * FROM quota_snapshot WHERE credential_id = ? ORDER BY fetched_at DESC, id DESC LIMIT 1')
      .get(credentialId) as SnapshotRow | undefined
    return row ? this.toSnapshot(row) : null
  }

  getLatestSnapshots(): Map<string, QuotaSnapshot> {
    const result = new Map<string, QuotaSnapshot>()
    for (const account of this.listAccounts()) {
      const snap = this.getLatestSnapshot(account.credentialId)
      if (snap) result.set(account.credentialId, snap)
    }
    return result
  }

  private toSnapshot(r: SnapshotRow): QuotaSnapshot {
    let meters: QuotaMeter[] = []
    let budgets: BudgetInfo[] = []
    try {
      meters = JSON.parse(r.meters_json) as QuotaMeter[]
    } catch {
      meters = []
    }
    try {
      budgets = r.budgets_json ? (JSON.parse(r.budgets_json) as BudgetInfo[]) : []
    } catch {
      budgets = []
    }
    return {
      credentialId: r.credential_id,
      integrationId: r.integration_id,
      fetchedAt: r.fetched_at,
      source: r.source as QuotaSource,
      status: r.status as QuotaStatus,
      meters,
      budgets,
      error: r.error,
    }
  }

  getHourly(credentialId: string, hourStart: number): { meterKey: string; min: number | null; avg: number | null; max: number | null; lastStatus: string }[] {
    const rows = this.db
      .prepare('SELECT meter_key, min_percent, avg_percent, max_percent, last_status FROM quota_hourly WHERE credential_id = ? AND hour_start = ? ORDER BY meter_key ASC')
      .all(credentialId, hourStart) as { meter_key: string; min_percent: number | null; avg_percent: number | null; max_percent: number | null; last_status: string }[]
    return rows.map((r) => ({ meterKey: r.meter_key, min: r.min_percent, avg: r.avg_percent, max: r.max_percent, lastStatus: r.last_status }))
  }

  cleanup(now: number): CleanupResult {
    const cutoff14d = now - 14 * 86400000
    const cutoffRaw = now - 7 * 86400000
    const cutoff12m = now - 365 * 86400000
    let snapshotsDeleted = 0
    let rawCleared = 0
    let hourlyDeleted = 0
    const tx = this.db.transaction(() => {
      snapshotsDeleted = this.db.prepare('DELETE FROM quota_snapshot WHERE fetched_at < ?').run(cutoff14d).changes
      rawCleared = this.db.prepare('UPDATE quota_snapshot SET raw_json = NULL WHERE raw_json IS NOT NULL AND fetched_at < ?').run(cutoffRaw).changes
      hourlyDeleted = this.db.prepare('DELETE FROM quota_hourly WHERE hour_start < ?').run(cutoff12m).changes
    })
    tx()
    return { snapshotsDeleted, rawCleared, hourlyDeleted }
  }

  // ---------- alerts ----------

  listAlertRules(): AlertRule[] {
    const rows = this.db
      .prepare('SELECT id, credential_id, meter_key, threshold, severity, enabled FROM alert_rule ORDER BY id ASC')
      .all() as { id: number; credential_id: string | null; meter_key: string; threshold: number; severity: string; enabled: number }[]
    return rows.map((r) => ({
      id: r.id,
      credentialId: r.credential_id,
      meterKey: r.meter_key,
      threshold: r.threshold,
      severity: r.severity === 'critical' ? 'critical' : 'warning',
      enabled: r.enabled === 1,
    }))
  }

  replaceAlertRules(inputs: AlertRuleInput[]): AlertRule[] {
    const tx = this.db.transaction(() => {
      const existing = new Set(this.listAlertRules().map((r) => r.id))
      const keep = new Set<number>()
      const update = this.db.prepare(
        'UPDATE alert_rule SET credential_id = ?, meter_key = ?, threshold = ?, severity = ?, enabled = ? WHERE id = ?',
      )
      const insert = this.db.prepare(
        'INSERT INTO alert_rule (credential_id, meter_key, threshold, severity, enabled) VALUES (?, ?, ?, ?, ?)',
      )
      for (const input of inputs) {
        const enabled = input.enabled === false ? 0 : 1
        const credentialId = input.credentialId ?? null
        if (typeof input.id === 'number' && existing.has(input.id)) {
          update.run(credentialId, input.meterKey, input.threshold, input.severity, enabled, input.id)
          keep.add(input.id)
        } else {
          const info = insert.run(credentialId, input.meterKey, input.threshold, input.severity, enabled)
          keep.add(Number(info.lastInsertRowid))
        }
      }
      for (const id of existing) {
        if (!keep.has(id)) this.db.prepare('DELETE FROM alert_rule WHERE id = ?').run(id)
      }
    })
    tx()
    return this.listAlertRules()
  }

  insertAlertEvent(input: {
    ruleId: number
    credentialId: string
    meterKey: string
    triggeredAt: number
    windowKey: string
    value: number
    resetAt: number | null
    source: string
  }): number | null {
    const info = this.db
      .prepare(
        `INSERT OR IGNORE INTO alert_event (rule_id, credential_id, meter_key, triggered_at, window_key, value, reset_at, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(input.ruleId, input.credentialId, input.meterKey, input.triggeredAt, input.windowKey, input.value, input.resetAt, input.source)
    return info.changes > 0 ? Number(info.lastInsertRowid) : null
  }

  listAlertEvents(limit = 50): AlertEventRecord[] {
    const rows = this.db
      .prepare(
        `SELECT e.id, e.rule_id, e.credential_id, e.meter_key, e.triggered_at, e.window_key, e.value, e.reset_at, e.source,
                r.severity, r.threshold, a.integration_id, a.label
         FROM alert_event e
         LEFT JOIN alert_rule r ON r.id = e.rule_id
         LEFT JOIN account_ref a ON a.credential_id = e.credential_id
         ORDER BY e.triggered_at DESC, e.id DESC
         LIMIT ?`,
      )
      .all(limit) as AlertEventRow[]
    return rows.map((r) => ({
      id: r.id,
      ruleId: r.rule_id,
      credentialId: r.credential_id,
      integrationId: r.integration_id ?? undefined,
      label: r.label ?? undefined,
      meterKey: r.meter_key,
      severity: r.severity ?? undefined,
      threshold: r.threshold ?? undefined,
      value: r.value ?? 0,
      source: r.source ?? '',
      triggeredAt: r.triggered_at,
      resetAt: r.reset_at,
      windowKey: r.window_key,
    }))
  }

  // ---------- notification deliveries ----------

  insertNotificationDelivery(input: {
    channelId: string
    channelName: string
    channelType: NotificationChannelType
    kind: NotificationDeliveryKind
    eventId: number | null
    status: NotificationDeliveryStatus
    error: string | null
    summary: string
    attemptedAt: number
  }): NotificationDeliveryRecord {
    const info = this.db
      .prepare(
        `INSERT INTO notification_delivery
          (channel_id, channel_name, channel_type, kind, event_id, status, error, summary, attempted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.channelId,
        input.channelName,
        input.channelType,
        input.kind,
        input.eventId,
        input.status,
        input.error,
        input.summary,
        input.attemptedAt,
      )
    return {
      id: Number(info.lastInsertRowid),
      channelId: input.channelId,
      channelName: input.channelName,
      channelType: input.channelType,
      kind: input.kind,
      eventId: input.eventId,
      status: input.status,
      error: input.error,
      summary: input.summary,
      attemptedAt: input.attemptedAt,
    }
  }

  private toDelivery(r: NotificationDeliveryRow): NotificationDeliveryRecord {
    return {
      id: r.id,
      channelId: r.channel_id,
      channelName: r.channel_name,
      channelType: (r.channel_type === 'wecom' ? 'wecom' : 'email') as NotificationChannelType,
      kind: (r.kind === 'test' ? 'test' : 'alert') as NotificationDeliveryKind,
      eventId: r.event_id,
      status: (r.status === 'failed' ? 'failed' : 'sent') as NotificationDeliveryStatus,
      error: r.error,
      summary: r.summary,
      attemptedAt: r.attempted_at,
    }
  }

  listNotificationDeliveries(limit = 50, channelId?: string): NotificationDeliveryRecord[] {
    const bounded = Math.min(500, Math.max(1, Math.trunc(limit)))
    const rows = channelId
      ? (this.db
          .prepare(
            `SELECT id, channel_id, channel_name, channel_type, kind, event_id, status, error, summary, attempted_at
             FROM notification_delivery WHERE channel_id = ? ORDER BY attempted_at DESC, id DESC LIMIT ?`,
          )
          .all(channelId, bounded) as NotificationDeliveryRow[])
      : (this.db
          .prepare(
            `SELECT id, channel_id, channel_name, channel_type, kind, event_id, status, error, summary, attempted_at
             FROM notification_delivery ORDER BY attempted_at DESC, id DESC LIMIT ?`,
          )
          .all(bounded) as NotificationDeliveryRow[])
    return rows.map((r) => this.toDelivery(r))
  }

  getLatestNotificationDelivery(channelId: string): NotificationDeliveryRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, channel_id, channel_name, channel_type, kind, event_id, status, error, summary, attempted_at
         FROM notification_delivery WHERE channel_id = ? ORDER BY attempted_at DESC, id DESC LIMIT 1`,
      )
      .get(channelId) as NotificationDeliveryRow | undefined
    return row ? this.toDelivery(row) : null
  }

  // ---------- poll state ----------

  recordPollSuccess(adapterId: string, now: number): void {
    this.db
      .prepare(
        `INSERT INTO poll_state (adapter_id, last_success_at, last_error, consecutive_failures) VALUES (?, ?, NULL, 0)
         ON CONFLICT(adapter_id) DO UPDATE SET last_success_at = excluded.last_success_at, last_error = NULL, consecutive_failures = 0`,
      )
      .run(adapterId, now)
  }

  recordPollFailure(adapterId: string, error: string, now: number): void {
    this.db
      .prepare(
        `INSERT INTO poll_state (adapter_id, last_success_at, last_error, consecutive_failures) VALUES (?, NULL, ?, 1)
         ON CONFLICT(adapter_id) DO UPDATE SET last_error = excluded.last_error, consecutive_failures = poll_state.consecutive_failures + 1`,
      )
      .run(adapterId, error)
  }

  listPollStates(): PollState[] {
    const rows = this.db
      .prepare('SELECT adapter_id, last_success_at, last_error, consecutive_failures FROM poll_state ORDER BY adapter_id ASC')
      .all() as { adapter_id: string; last_success_at: number | null; last_error: string | null; consecutive_failures: number }[]
    return rows.map((r) => ({
      adapterId: r.adapter_id,
      lastSuccessAt: r.last_success_at,
      lastError: r.last_error,
      consecutiveFailures: r.consecutive_failures,
    }))
  }
}
