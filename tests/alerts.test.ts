import { describe, expect, it } from 'vitest'
import { AlertEngine, ruleMatches } from '../src/alerts/engine'
import type { QuotaSnapshot } from '../src/core/types'
import { openDb } from '../src/store/db'
import { Repository } from '../src/store/repository'
import { tempDir } from './helpers'

function makeRepo() {
  const dir = tempDir()
  const db = openDb(`${dir}/workbench.db`)
  const repo = new Repository(db)
  repo.ensureDefaults()
  repo.upsertAccounts(
    [
      { credentialId: 'cred-go-2', integrationId: 'opencode-go', label: 'Go Two', credentialType: 'key', active: true, readonly: false },
      { credentialId: 'cred-console', integrationId: 'opencode', label: 'Console OAuth', credentialType: 'oauth', active: false, readonly: false },
    ],
    1,
  )
  return { db, repo, engine: new AlertEngine(repo) }
}

function makeSnapshot(over: Partial<QuotaSnapshot> = {}): QuotaSnapshot {
  return {
    credentialId: 'cred-go-2',
    integrationId: 'opencode-go',
    fetchedAt: 1_700_000_000_000,
    source: 'official',
    status: 'healthy',
    meters: [{ key: 'monthly', label: '每月', percent: 85, limited: false, resetsAt: 1_700_100_000_000 }],
    budgets: [],
    error: null,
    ...over,
  }
}

describe('AlertEngine', () => {
  it('matches wildcard and explicit meter rules', () => {
    const rule = { id: 1, credentialId: null, meterKey: '*', threshold: 80, severity: 'warning' as const, enabled: true }
    expect(ruleMatches(rule, 'x', 'monthly')).toBe(true)
    expect(ruleMatches({ ...rule, meterKey: 'budget:*' }, 'x', 'budget:b1')).toBe(true)
    expect(ruleMatches({ ...rule, meterKey: 'budget:*' }, 'x', 'monthly')).toBe(false)
    expect(ruleMatches({ ...rule, credentialId: 'other' }, 'x', 'monthly')).toBe(false)
    expect(ruleMatches({ ...rule, enabled: false }, 'x', 'monthly')).toBe(false)
  })

  it('fires once per meter+window, dedupes repeats, and re-fires on a new reset window', () => {
    const { db, repo, engine } = makeRepo()
    const snap = makeSnapshot()
    const first = engine.evaluate(snap, 1000)
    expect(first).toHaveLength(1)
    expect(first[0]).toMatchObject({ severity: 'warning', threshold: 80, value: 85, credentialId: 'cred-go-2', meterKey: 'monthly', source: 'official' })
    expect(engine.evaluate(snap, 2000)).toHaveLength(0)
    const newWindow = engine.evaluate(
      makeSnapshot({ meters: [{ key: 'monthly', label: '每月', percent: 85, limited: false, resetsAt: 1_800_000_000_000 }] }),
      3000,
    )
    expect(newWindow).toHaveLength(1)
    const events = repo.listAlertEvents(10)
    expect(events.length).toBeGreaterThanOrEqual(2)
    expect(events[0]).toMatchObject({
      credentialId: 'cred-go-2',
      integrationId: 'opencode-go',
      label: 'Go Two',
      meterKey: 'monthly',
      threshold: 80,
      severity: 'warning',
      source: 'official',
    })
    db.close()
  })

  it('fires only the critical event when percent >= 95 and treats limited as exhausted', () => {
    const { db, repo, engine } = makeRepo()
    const critical = engine.evaluate(
      makeSnapshot({ meters: [{ key: 'monthly', label: '每月', percent: 96, limited: false, resetsAt: 1_700_100_000_000 }] }),
      1000,
    )
    expect(critical).toHaveLength(1)
    expect(critical[0]).toMatchObject({ severity: 'critical', threshold: 95, value: 96 })

    const limited = engine.evaluate(
      makeSnapshot({ credentialId: 'cred-console', integrationId: 'opencode', meters: [{ key: 'budget:b1', label: '预算 b1', percent: 12, limited: true, resetsAt: 1_700_100_000_000 }] }),
      2000,
    )
    expect(limited).toHaveLength(1)
    expect(limited[0]).toMatchObject({ severity: 'critical', threshold: 95, value: 12, meterKey: 'budget:b1' })

    // Same window: no duplicate events
    expect(engine.evaluate(makeSnapshot({ meters: [{ key: 'monthly', label: '每月', percent: 97, limited: false, resetsAt: 1_700_100_000_000 }] }), 3000)).toHaveLength(0)
    expect(repo.listAlertEvents(10)).toHaveLength(2)
    db.close()
  })

  it('respects configured rules and natural UTC bucket when resetsAt is missing', () => {
    const { db, repo, engine } = makeRepo()
    const rules = repo.listAlertRules()
    repo.replaceAlertRules([
      { id: rules[0].id, credentialId: 'cred-go-2', meterKey: 'monthly', threshold: 50, severity: 'warning', enabled: true },
    ])
    const snap = makeSnapshot({
      meters: [{ key: 'monthly', label: '每月', percent: 60, limited: false }],
    })
    // 2026-12-29T08:00:00Z and same month later -> same natural month bucket => dedupe
    const t1 = Date.parse('2026-12-29T08:00:00Z')
    const t2 = Date.parse('2026-12-30T09:00:00Z')
    const e1 = engine.evaluate({ ...snap, fetchedAt: t1 }, t1)
    expect(e1).toHaveLength(1)
    expect(e1[0].windowKey).toBe('monthly:m:2026-12')
    expect(engine.evaluate({ ...snap, fetchedAt: t2 }, t2)).toHaveLength(0)
    // Next month -> new bucket
    const t3 = Date.parse('2027-01-01T00:00:00Z')
    expect(engine.evaluate({ ...snap, fetchedAt: t3 }, t3)).toHaveLength(1)
    // Other account does not match credential-specific rule
    expect(engine.evaluate({ ...snap, credentialId: 'cred-console', fetchedAt: t3 }, t3)).toHaveLength(0)
    db.close()
  })
})
