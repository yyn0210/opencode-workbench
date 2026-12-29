import { describe, expect, it } from 'vitest'
import { openDb, tableNames } from '../src/store/db'
import { Repository } from '../src/store/repository'
import type { QuotaSnapshot } from '../src/core/types'
import { tempDir } from './helpers'

function snapshot(over: Partial<QuotaSnapshot> = {}): QuotaSnapshot {
  return {
    credentialId: 'cred-1',
    integrationId: 'opencode-go',
    fetchedAt: 1_700_000_000_000,
    source: 'official',
    status: 'healthy',
    meters: [
      { key: 'rolling_5h', label: '5 小时滚动', percent: 10, limited: false, resetsAt: 1_700_003_600_000 },
      { key: 'monthly', label: '每月', percent: 30, limited: false, resetsAt: 1_700_100_000_000 },
    ],
    budgets: [],
    error: null,
    ...over,
  }
}

describe('Repository', () => {
  it('creates all required tables and seeds defaults', () => {
    const dir = tempDir()
    const db = openDb(`${dir}/workbench.db`)
    const tables = tableNames(db)
    expect(tables).toEqual(
      expect.arrayContaining([
        'account_ref',
        'quota_snapshot',
        'quota_hourly',
        'alert_rule',
        'alert_event',
        'poll_state',
        'setting',
        'notification_delivery',
      ]),
    )
    const repo = new Repository(db, { pollIntervalMs: 45000 })
    repo.ensureDefaults()
    expect(repo.getSettings()).toEqual({ pollIntervalMs: 45000, notifyEnabled: true, debugRawSnapshots: false })
    const rules = repo.listAlertRules()
    expect(rules).toHaveLength(2)
    expect(rules.map((r) => [r.meterKey, r.threshold, r.severity])).toEqual([
      ['*', 80, 'warning'],
      ['*', 95, 'critical'],
    ])
    repo.ensureDefaults()
    expect(repo.listAlertRules()).toHaveLength(2)
    db.close()
  })

  it('upserts accounts, deletes missing accounts, and lists them', () => {
    const dir = tempDir()
    const db = openDb(`${dir}/workbench.db`)
    const repo = new Repository(db)
    const first = repo.upsertAccounts(
      [
        { credentialId: 'a', integrationId: 'opencode-go', label: 'A', credentialType: 'key', active: true, readonly: false },
        { credentialId: 'env:1:KEY', integrationId: 'x', label: 'KEY', credentialType: 'environment', active: false, readonly: true },
      ],
      100,
    )
    expect(first).toHaveLength(2)
    expect(first.find((a) => a.credentialId === 'a')).toMatchObject({ firstSeenAt: 100, lastSeenAt: 100, active: true })
    const second = repo.upsertAccounts(
      [{ credentialId: 'a', integrationId: 'opencode-go', label: 'A2', credentialType: 'key', active: false, readonly: false }],
      200,
    )
    expect(second).toHaveLength(1)
    expect(second[0]).toMatchObject({ label: 'A2', firstSeenAt: 100, lastSeenAt: 200, active: false })
    expect(repo.getAccount('env:1:KEY')).toBeNull()
    db.close()
  })

  it('stores snapshots, aggregates hourly values, and applies retention cleanup', () => {
    const dir = tempDir()
    const db = openDb(`${dir}/workbench.db`)
    const repo = new Repository(db)
    repo.ensureDefaults()
    repo.upsertAccounts([{ credentialId: 'cred-1', integrationId: 'opencode-go', label: 'A', credentialType: 'key', active: true, readonly: false }], 1)

    const now = 2_000_000_000_000
    const hourStart = Math.floor(now / 3600000) * 3600000
    repo.insertSnapshot(snapshot({ fetchedAt: hourStart + 1000, meters: [{ key: 'monthly', label: '每月', percent: 10, limited: false }] }))
    repo.insertSnapshot(snapshot({ fetchedAt: hourStart + 2000, meters: [{ key: 'monthly', label: '每月', percent: 20, limited: false }] }))
    repo.insertSnapshot(snapshot({ fetchedAt: hourStart + 3000, meters: [{ key: 'monthly', label: '每月', percent: 30, limited: false }] }), { debugRaw: true })
    const latest = repo.getLatestSnapshot('cred-1')
    expect(latest?.meters[0].percent).toBe(30)
    const hourly = repo.getHourly('cred-1', hourStart)
    expect(hourly).toEqual([{ meterKey: 'monthly', min: 10, avg: 20, max: 30, lastStatus: 'healthy' }])

    const rawRow = (id: number) => ((db.prepare('SELECT raw_json FROM quota_snapshot WHERE id = ?').get(id) as { raw_json: string | null } | undefined)?.raw_json ?? null)
    const rows = db.prepare('SELECT id, fetched_at FROM quota_snapshot ORDER BY id ASC').all() as { id: number; fetched_at: number }[]
    expect(rawRow(rows[0].id)).toBeNull()
    expect(rawRow(rows[1].id)).toBeNull()
    expect(rawRow(rows[2].id)).not.toBeNull()

    // error snapshot stores raw_json even when debug is off
    const err = repo.insertSnapshot(snapshot({ fetchedAt: hourStart + 4000, status: 'unknown', meters: [], error: 'boom' }))
    expect(rawRow(err.id)).not.toBeNull()

    // retention
    const old20 = repo.insertSnapshot(snapshot({ fetchedAt: now - 20 * 86400000 }), { debugRaw: true })
    const old10 = repo.insertSnapshot(snapshot({ fetchedAt: now - 10 * 86400000 }), { debugRaw: true })
    const recent = repo.insertSnapshot(snapshot({ fetchedAt: now - 3600000 }), { debugRaw: true })
    const oldHourStart = Math.floor((now - 400 * 86400000) / 3600000) * 3600000
    db.prepare(
      'INSERT INTO quota_hourly (credential_id, meter_key, hour_start, min_percent, avg_percent, max_percent, last_status) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('cred-1', 'monthly', oldHourStart, 1, 1, 1, 'healthy')
    const res = repo.cleanup(now)
    expect(res.snapshotsDeleted).toBeGreaterThanOrEqual(1)
    expect(rawRow(old20.id)).toBeNull() // row deleted
    expect(rawRow(old10.id)).toBeNull() // raw cleared
    expect(rawRow(recent.id)).not.toBeNull() // recent raw kept
    expect(repo.getHourly('cred-1', oldHourStart)).toEqual([])
    expect(repo.listAccounts()).toHaveLength(1)
    expect(repo.listAlertRules()).toHaveLength(2)
    expect(repo.getSettings().pollIntervalMs).toBe(45000)
    db.close()
  })

  it('replaces alert rules (update/add/delete) and records poll state', () => {
    const dir = tempDir()
    const db = openDb(`${dir}/workbench.db`)
    const repo = new Repository(db)
    repo.ensureDefaults()
    const initial = repo.listAlertRules()
    const updated = repo.replaceAlertRules([
      { id: initial[0].id, credentialId: 'cred-x', meterKey: 'monthly', threshold: 60, severity: 'warning', enabled: false },
      { credentialId: null, meterKey: 'budget:*', threshold: 70, severity: 'critical', enabled: true },
    ])
    expect(updated).toHaveLength(2)
    expect(updated.find((r) => r.id === initial[0].id)).toMatchObject({ credentialId: 'cred-x', meterKey: 'monthly', threshold: 60, enabled: false })
    expect(updated.some((r) => r.id === initial[1].id)).toBe(false)
    expect(updated.some((r) => r.meterKey === 'budget:*' && r.severity === 'critical')).toBe(true)

    repo.recordPollFailure('opencode-go', 'err1', 1)
    repo.recordPollFailure('opencode-go', 'err2', 2)
    let state = repo.listPollStates().find((s) => s.adapterId === 'opencode-go')
    expect(state).toMatchObject({ consecutiveFailures: 2, lastError: 'err2', lastSuccessAt: null })
    repo.recordPollSuccess('opencode-go', 3)
    state = repo.listPollStates().find((s) => s.adapterId === 'opencode-go')
    expect(state).toMatchObject({ consecutiveFailures: 0, lastError: null, lastSuccessAt: 3 })
    db.close()
  })

  it('records and queries notification deliveries ordered by time', () => {
    const dir = tempDir()
    const db = openDb(`${dir}/workbench.db`)
    const repo = new Repository(db)
    const first = repo.insertNotificationDelivery({
      channelId: 'ch_a',
      channelName: 'Mail A',
      channelType: 'email',
      kind: 'alert',
      eventId: 11,
      status: 'sent',
      error: null,
      summary: 'A · monthly · 严重 96%',
      attemptedAt: 1000,
    })
    const second = repo.insertNotificationDelivery({
      channelId: 'ch_b',
      channelName: 'WeCom B',
      channelType: 'wecom',
      kind: 'alert',
      eventId: 11,
      status: 'failed',
      error: 'boom',
      summary: 'A · monthly · 严重 96%',
      attemptedAt: 2000,
    })
    const third = repo.insertNotificationDelivery({
      channelId: 'ch_a',
      channelName: 'Mail A',
      channelType: 'email',
      kind: 'test',
      eventId: null,
      status: 'sent',
      error: null,
      summary: '测试通知',
      attemptedAt: 3000,
    })
    expect(first).toMatchObject({ id: expect.any(Number), kind: 'alert', eventId: 11, status: 'sent' })
    expect(second).toMatchObject({ status: 'failed', error: 'boom' })
    expect(third).toMatchObject({ kind: 'test', eventId: null })

    expect(repo.listNotificationDeliveries(50).map((d) => d.id)).toEqual([third.id, second.id, first.id])
    expect(repo.listNotificationDeliveries(2).map((d) => d.id)).toEqual([third.id, second.id])
    expect(repo.listNotificationDeliveries(50, 'ch_a').map((d) => d.id)).toEqual([third.id, first.id])
    expect(repo.getLatestNotificationDelivery('ch_a')?.id).toBe(third.id)
    expect(repo.getLatestNotificationDelivery('ch_b')?.id).toBe(second.id)
    expect(repo.getLatestNotificationDelivery('missing')).toBeNull()
    db.close()
  })
})
