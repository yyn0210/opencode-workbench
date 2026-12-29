import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { OpencodeGoAdapter } from '../src/adapters/opencode-go'
import { OpencodeConsoleAdapter } from '../src/adapters/opencode-console'
import { QuotaFetchError } from '../src/core/errors'
import type { AccountRef } from '../src/core/types'
import { startFakeQuota, type FakeQuotaHandle } from './helpers'

const UA = 'OpenCode-Workbench/0.1'

function account(over: Partial<AccountRef>): AccountRef {
  return {
    credentialId: 'cred-1',
    integrationId: 'opencode-go',
    label: 'Test',
    credentialType: 'key',
    active: true,
    firstSeenAt: 1,
    lastSeenAt: 1,
    readonly: false,
    ...over,
  }
}

describe('adapters', () => {
  let quota: FakeQuotaHandle

  beforeAll(async () => {
    quota = await startFakeQuota()
  })

  afterAll(async () => {
    await quota.close()
  })

  describe('OpencodeGoAdapter', () => {
    const adapter = () => new OpencodeGoAdapter({ baseUrl: quota.url, timeoutMs: 5000 })

    it('fetches independent meters for two Go keys and never sends org headers', async () => {
      const goAccount = (id: string, label: string): AccountRef => account({ credentialId: id, label })
      const a1 = await adapter().fetch(goAccount('cred-go-1', 'Go One'), {
        now: 1_700_000_000_000,
        credential: { kind: 'key', key: 'go-key-1' },
        userAgent: UA,
      })
      const a2 = await adapter().fetch(goAccount('cred-go-2', 'Go Two'), {
        now: 1_700_000_000_000,
        credential: { kind: 'key', key: 'go-key-2' },
        userAgent: UA,
      })
      expect(a1.meters.map((m) => [m.key, m.percent])).toEqual([
        ['rolling_5h', 10],
        ['weekly', 20],
        ['monthly', 30],
      ])
      expect(a1.meters[0].label).toBe('5 小时滚动')
      expect(a1.meters[0].resetsAt).toBe(Date.parse('2026-12-29T14:00:00.000Z'))
      expect(a1.meters.every((m) => m.limited === false)).toBe(true)
      expect(a1.status).toBe('healthy')
      expect(a1.source).toBe('official')
      expect(a1.budgets).toEqual([])

      expect(a2.meters.map((m) => m.percent)).toEqual([40, 50, 96])
      expect(a2.status).toBe('critical')

      const goReqs = quota.state.requestLog.filter((r) => r.path === '/zen/go/v1/usage' && r.authorization?.includes('go-key'))
      expect(goReqs.length).toBeGreaterThanOrEqual(2)
      expect(goReqs.every((r) => r.goOrgId === null && r.orgId === null)).toBe(true)
      expect(goReqs.every((r) => r.userAgent === UA)).toBe(true)
    })

    it('maps rate-limited status to limited and exhausted', async () => {
      const snap = await adapter().fetch(account({}), {
        now: 1000,
        credential: { kind: 'key', key: 'go-key-limited' },
        userAgent: UA,
      })
      expect(snap.meters.find((m) => m.key === 'rolling_5h')?.limited).toBe(true)
      expect(snap.status).toBe('exhausted')
    })

    it('maps 401 expired key to readable credential error', async () => {
      await expect(
        adapter().fetch(account({}), {
          now: 1000,
          credential: { kind: 'key', key: 'expired-key' },
          userAgent: UA,
        }),
      ).rejects.toMatchObject({ kind: 'auth' })
      try {
        await adapter().fetch(account({}), { now: 1000, credential: { kind: 'key', key: 'expired-key' }, userAgent: UA })
      } catch (error) {
        expect(error).toBeInstanceOf(QuotaFetchError)
        expect((error as Error).message).toContain('凭证失效')
        expect((error as Error).message).toContain('过期')
      }
    })

    it('maps Cloudflare 1010 403 to gateway error', async () => {
      await expect(
        adapter().fetch(account({}), {
          now: 1000,
          credential: { kind: 'key', key: 'cf-key' },
          userAgent: UA,
        }),
      ).rejects.toMatchObject({ kind: 'gateway' })
    })
  })

  describe('OpencodeConsoleAdapter', () => {
    const consoleAccount = () =>
      account({ credentialId: 'cred-console', integrationId: 'opencode', label: 'Console OAuth', credentialType: 'oauth' })
    const consoleCredential = (over: Record<string, unknown> = {}) => ({
      kind: 'oauth' as const,
      accessToken: 'console-access-token',
      metadata: { server: `${quota.url}/console`, orgID: 'wrk_test', orgName: 'Test Workspace', ...over },
    })

    it('fetches budgets + Go usage with the right headers and derives meters', async () => {
      const snap = await new OpencodeConsoleAdapter({ timeoutMs: 5000 }).fetch(consoleAccount(), {
        now: 1000,
        credential: consoleCredential(),
        userAgent: UA,
      })
      expect(snap.source).toBe('official')
      expect(snap.budgets).toHaveLength(1)
      expect(snap.budgets[0]).toMatchObject({ id: 'b1', limit: 50, spent: 18, currency: 'USD' })
      expect(snap.budgets[0].resetsAt).toBe(Date.parse('2027-01-01T00:00:00.000Z'))
      const byKey = Object.fromEntries(snap.meters.map((m) => [m.key, m]))
      expect(byKey.rolling_5h.percent).toBe(5)
      expect(byKey.weekly.percent).toBe(10)
      expect(byKey.monthly.percent).toBe(15)
      expect(byKey['budget:b1'].percent).toBeCloseTo(36, 5)
      expect(byKey['budget:b1'].limited).toBe(false)
      expect(snap.status).toBe('healthy')
      const budgetReqs = quota.state.requestLog.filter((r) => r.path === '/console/api/policies/current-budgets' && r.orgId === 'wrk_test')
      expect(budgetReqs.length).toBeGreaterThan(0)
      const goReqs = quota.state.requestLog.filter((r) => r.path === '/zen/go/v1/usage' && r.goOrgId === 'wrk_test')
      expect(goReqs.length).toBeGreaterThan(0)
    })

    it('handles empty budgets and limit<=0 budgets without budget meters', async () => {
      quota.state.budgets = []
      const snapEmpty = await new OpencodeConsoleAdapter({ timeoutMs: 5000 }).fetch(consoleAccount(), {
        now: 1000,
        credential: consoleCredential(),
        userAgent: UA,
      })
      expect(snapEmpty.budgets).toEqual([])
      expect(snapEmpty.meters.map((m) => m.key)).toEqual(['rolling_5h', 'weekly', 'monthly'])

      quota.state.budgets = [
        { ruleID: 'zero', limitDollars: 0, spentDollars: 5, scope: 'combined', per: 'month', coverage: 'all', models: [], vendors: [], picked: true, shared: false, resetsAt: '2027-01-01T00:00:00.000Z' },
      ]
      const snapZero = await new OpencodeConsoleAdapter({ timeoutMs: 5000 }).fetch(consoleAccount(), {
        now: 1000,
        credential: consoleCredential(),
        userAgent: UA,
      })
      expect(snapZero.budgets).toHaveLength(1)
      expect(snapZero.meters.some((m) => m.key === 'budget:zero')).toBe(false)
      expect(snapZero.status).toBe('healthy')

      quota.state.budgets = [
        { ruleID: 'over', limitDollars: 10, spentDollars: 12, scope: 'combined', per: 'month', coverage: 'all', models: [], vendors: [], picked: true, shared: false, resetsAt: '2027-01-01T00:00:00.000Z' },
      ]
      const snapOver = await new OpencodeConsoleAdapter({ timeoutMs: 5000 }).fetch(consoleAccount(), {
        now: 1000,
        credential: consoleCredential(),
        userAgent: UA,
      })
      expect(snapOver.meters.find((m) => m.key === 'budget:over')?.limited).toBe(true)
      expect(snapOver.status).toBe('exhausted')
      quota.state.budgets = [
        { ruleID: 'b1', limitDollars: 50, spentDollars: 18, scope: 'combined', per: 'month', coverage: 'all', models: [], vendors: [], picked: true, shared: false, resetsAt: '2027-01-01T00:00:00.000Z' },
      ]
    })

    it('handles expired API key credential with auth error and Cloudflare with gateway error', async () => {
      const keyAcc = account({ credentialId: 'cred-api-key', integrationId: 'opencode', credentialType: 'key' })
      await expect(
        new OpencodeConsoleAdapter({ consoleBaseUrl: `${quota.url}/console`, timeoutMs: 5000 }).fetch(keyAcc, {
          now: 1000,
          credential: { kind: 'key', key: 'expired-key' },
          userAgent: UA,
        }),
      ).rejects.toMatchObject({ kind: 'auth' })

      await expect(
        new OpencodeConsoleAdapter({ timeoutMs: 5000 }).fetch(consoleAccount(), {
          now: 1000,
          credential: { kind: 'oauth', accessToken: 'cf-key', metadata: { server: `${quota.url}/console`, orgID: 'wrk_test' } },
          userAgent: UA,
        }),
      ).rejects.toMatchObject({ kind: 'gateway' })
    })
  })
})
