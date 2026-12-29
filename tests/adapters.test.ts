import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ConsoleApiClient } from '../src/console/client'
import { ConsoleKeyAdapter } from '../src/adapters/opencode-console'
import { QuotaFetchError } from '../src/core/errors'
import type { AccountRef } from '../src/core/types'
import { goUsage, startFakeConsoleApi, type FakeConsoleHandle } from './helpers'

const UA = 'OpenCode-Workbench/0.1'

function makeAccount(over: Partial<AccountRef> = {}): AccountRef {
  return {
    credentialId: 'acct-1',
    integrationId: 'opencode',
    label: 'One',
    credentialType: 'key',
    active: true,
    firstSeenAt: 1,
    lastSeenAt: 1,
    readonly: false,
    ...over,
  }
}

describe('ConsoleApiClient & ConsoleKeyAdapter', () => {
  let fake: FakeConsoleHandle
  let client: ConsoleApiClient
  let adapter: ConsoleKeyAdapter

  beforeAll(async () => {
    fake = await startFakeConsoleApi()
    client = new ConsoleApiClient({
      consoleBaseUrl: `${fake.url}/console`,
      goBaseUrl: fake.url,
      timeoutMs: 5000,
      userAgent: UA,
    })
    adapter = new ConsoleKeyAdapter(client)
  })

  afterAll(async () => {
    await fake.close()
  })

  it('pages /api/v2/me into account identity for personal and service keys', async () => {
    const me = await client.me('readonly-key-1')
    expect(me).toMatchObject({
      workspaceId: 'wrk_one',
      workspaceName: 'Workspace One',
      identity: 'one@example.com',
      keyId: 'sk_one',
      keyPrefix: 'oc_sk_one',
      credentialKind: 'personal_key',
      effectiveRole: 'owner',
      permissions: 'read',
      expiresAt: null,
    })
    expect(me.scopes).toContain('usage:read')

    const svc = await client.me('readonly-key-3')
    expect(svc).toMatchObject({ credentialKind: 'service_key', identity: 'one@example.com', keyId: 'sk_three' })
    expect(svc.expiresAt).toBe(Date.parse('2027-06-01T00:00:00.000Z'))

    const reqs = fake.state.requestLog.filter((r) => r.path === '/console/api/v2/me')
    expect(reqs.length).toBeGreaterThan(0)
    expect(reqs.every((r) => r.userAgent === UA)).toBe(true)
    expect(reqs.every((r) => r.authorization?.startsWith('Bearer '))).toBe(true)
  })

  it('maps expired and invalid keys to readable auth errors', async () => {
    await expect(client.me('expired-key')).rejects.toMatchObject({ kind: 'auth' })
    await expect(client.me('unknown-key')).rejects.toMatchObject({ kind: 'auth' })
    try {
      await client.me('expired-key')
    } catch (error) {
      expect(error).toBeInstanceOf(QuotaFetchError)
      expect((error as Error).message).toContain('凭证失效')
    }
  })

  it('reads Go usage per key, handles rate-limited, missing Go subscription and gateway errors', async () => {
    const meters = await client.goUsageMeters('readonly-key-1')
    expect(meters.map((m) => [m.key, m.percent])).toEqual([
      ['rolling_5h', 10],
      ['weekly', 20],
      ['monthly', 30],
    ])
    expect(meters.every((m) => m.limited === false)).toBe(true)
    expect(meters[0].resetsAt).toBe(Date.parse('2026-12-29T14:00:00.000Z'))

    const limited = await client.goUsageMeters('limited-key')
    expect(limited.find((m) => m.key === 'rolling_5h')?.limited).toBe(true)

    await expect(client.goUsageMeters('no-usage-perm-key')).resolves.toEqual([])
    await expect(client.goUsageMeters('expired-key')).rejects.toMatchObject({ kind: 'auth' })
    await expect(client.goUsageMeters('cf-key')).rejects.toMatchObject({ kind: 'gateway' })
  })

  it('reads budgets, derives usage meters, and ignores non-positive limits', async () => {
    const one = await client.readBudgets('readonly-key-1')
    expect(one.budgets).toEqual([expect.objectContaining({ id: 'b1', limit: 50, spent: 18, currency: 'USD' })])
    expect(one.budgets[0].resetsAt).toBe(Date.parse('2027-01-01T00:00:00.000Z'))
    expect(one.meters).toHaveLength(1)
    expect(one.meters[0]).toMatchObject({ key: 'budget:b1', limited: false })
    expect(one.meters[0].percent).toBeCloseTo(36, 5)

    await expect(client.readBudgets('readonly-key-2')).resolves.toEqual({ budgets: [], meters: [] })

    const two = fake.state.accounts.get('readonly-key-2')!
    two.budgets = [
      { ruleID: 'zero', limitDollars: 0, spentDollars: 5, scope: 'combined', per: 'month', coverage: 'all', models: [], vendors: [], picked: true, shared: false, resetsAt: '2027-01-01T00:00:00.000Z' },
    ]
    const zero = await client.readBudgets('readonly-key-2')
    expect(zero.budgets).toHaveLength(1)
    expect(zero.meters).toEqual([])

    two.budgets = [
      { ruleID: 'over', limitDollars: 10, spentDollars: 12, scope: 'combined', per: 'month', coverage: 'all', models: [], vendors: [], picked: true, shared: false, resetsAt: '2027-01-01T00:00:00.000Z' },
    ]
    const over = await client.readBudgets('readonly-key-2')
    expect(over.meters[0]).toMatchObject({ key: 'budget:over', limited: true })
    two.budgets = []
  })

  it('exports usage CSV and maps 403/401/gateway errors', async () => {
    const csv = await client.exportUsage('readonly-key-1', '7d')
    expect(csv).toContain('day,user_type,user_id')
    expect(csv).toContain('opencode-go')
    await expect(client.exportUsage('no-usage-perm-key', '7d')).rejects.toMatchObject({ kind: 'forbidden' })
    await expect(client.exportUsage('expired-key', '7d')).rejects.toMatchObject({ kind: 'auth' })
    await expect(client.exportUsage('cf-key', '7d')).rejects.toMatchObject({ kind: 'gateway' })
  })

  it('adapter combines Go meters and budgets into a snapshot with derived status', async () => {
    const ctx = { now: 1_700_000_000_000, credential: { kind: 'console_key' as const, key: 'readonly-key-1' }, userAgent: UA }
    const one = await adapter.fetch(makeAccount(), ctx)
    expect(one).toMatchObject({ credentialId: 'acct-1', integrationId: 'opencode', source: 'official', status: 'healthy', error: null })
    expect(one.budgets).toHaveLength(1)
    expect(one.meters.map((m) => m.key).sort()).toEqual(['budget:b1', 'monthly', 'rolling_5h', 'weekly'])

    const two = await adapter.fetch(makeAccount({ credentialId: 'acct-2' }), { ...ctx, credential: { kind: 'console_key', key: 'readonly-key-2' } })
    expect(two.status).toBe('critical')
    expect(two.budgets).toEqual([])

    const limited = await adapter.fetch(makeAccount({ credentialId: 'acct-3' }), { ...ctx, credential: { kind: 'console_key', key: 'limited-key' } })
    expect(limited.status).toBe('exhausted')

    await expect(adapter.fetch(makeAccount(), { ...ctx, credential: { kind: 'console_key', key: 'expired-key' } })).rejects.toMatchObject({ kind: 'auth' })

    expect(adapter.match(makeAccount(), null)).toBe(true)
    expect(adapter.match(makeAccount(), { kind: 'console_key', key: 'x' })).toBe(true)
    expect(adapter.match(makeAccount({ integrationId: 'other' }), null)).toBe(false)
  })

  it('adapter returns unknown status when Go subscription is absent and budgets are empty', async () => {
    const snap = await adapter.fetch(makeAccount(), {
      now: 1000,
      credential: { kind: 'console_key', key: 'no-usage-perm-key' },
      userAgent: UA,
    })
    expect(snap.status).toBe('unknown')
    expect(snap.meters).toEqual([])
    expect(snap.budgets).toEqual([])
    expect(snap.error).toBeNull()
  })
})
