import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { serve } from '@hono/node-server'
import { defaultConfig } from '../src/core/config'
import { createWorkbench, type Workbench } from '../src/server/workbench'
import {
  FAKE_SECRETS,
  createTestAdmin,
  defaultFakeAccounts,
  startFakeConsoleApi,
  tempDir,
  writeAccountsConfig,
  type FakeConsoleOptions,
} from './helpers'

interface CallOpts {
  body?: unknown
  headers?: Record<string, string>
  url?: string
}

async function call(wb: Workbench, method: string, urlPath: string, opts: CallOpts = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const url = opts.url ?? `http://127.0.0.1:4310${urlPath}`
  const res = await wb.app.fetch(new Request(url, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined }))
  const text = await res.text()
  let json: any
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: res.status, json, text, headers: res.headers }
}

const CONFIRM = { 'x-ocw-confirm': 'true' }

async function setup(
  opts: {
    accounts?: { id: string; label: string; apiKey: string }[]
    env?: Record<string, string>
    fakeOpts?: Partial<FakeConsoleOptions>
  } = {},
) {
  const dir = tempDir()
  const dataDir = path.join(dir, 'data')
  const fake = await startFakeConsoleApi(opts.fakeOpts)
  const accounts =
    opts.accounts ??
    [
      { id: 'acct-1', label: 'One', apiKey: 'readonly-key-1' },
      { id: 'acct-2', label: 'Two', apiKey: 'readonly-key-2' },
      { id: 'acct-3', label: 'Three', apiKey: 'readonly-key-3' },
      { id: 'acct-exp', label: 'Expired', apiKey: 'expired-key' },
    ]
  writeAccountsConfig(dataDir, accounts)
  const savedEnv: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(opts.env ?? {})) {
    savedEnv[key] = process.env[key]
    process.env[key] = value
  }
  const config = defaultConfig({
    dataDir,
    consoleBaseUrl: `${fake.url}/console`,
    goBaseUrl: fake.url,
    pollIntervalMs: 45000,
    requestTimeoutMs: 5000,
    webDistDir: path.resolve('dist/web'),
  })
  const wb = createWorkbench({ config })
  const cookie = await createTestAdmin(wb)
  return {
    wb,
    fake,
    dataDir,
    dir,
    cookie,
    call: (method: string, urlPath: string, opts: CallOpts = {}) =>
      call(wb, method, urlPath, { ...opts, headers: { cookie, ...(opts.headers ?? {}) } }),
    close: async () => {
      await wb.close()
      await fake.close()
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    },
  }
}

describe('HTTP API (Console API key mode)', () => {
  it('lists accounts with workspace metadata from /api/v2/me and no secrets', async () => {
    const ctx = await setup()
    try {
      const res = await ctx.call('GET', '/api/accounts')
      expect(res.status).toBe(200)
      const items = res.json.items as any[]
      expect((items as any[]).map((i) => i.name).sort()).toEqual(['Expired', 'One', 'Three', 'Two'])
      const one = items.find((i) => i.credentialId === 'acct-1')
      expect(one).toMatchObject({
        name: 'One',
        label: 'One',
        integrationId: 'opencode',
        credentialType: 'key',
        workspaceId: 'wrk_one',
        workspaceName: 'Workspace One',
        identity: 'one@example.com',
        keyPrefix: 'oc_sk_one',
        effectiveRole: 'owner',
        permissions: 'read',
        source: 'file',
      })
      expect(one.scopes).toEqual(expect.arrayContaining(['usage:read', 'budgets:read', 'models:read']))
      const three = items.find((i) => i.credentialId === 'acct-3')
      expect(three).toMatchObject({ credentialKind: 'service_key', effectiveRole: 'admin', workspaceName: 'Workspace One' })
      const exp = items.find((i) => i.credentialId === 'acct-exp')
      expect(exp.lastError).toContain('凭证失效')
      for (const secret of FAKE_SECRETS) expect(res.text).not.toContain(secret)

      const sync = await ctx.call('POST', '/api/accounts/sync')
      expect(sync.status).toBe(200)
      expect((sync.json.items as any[]).length).toBe(4)
    } finally {
      await ctx.close()
    }
  })

  it('adds, renames and deletes API key accounts with confirm header', async () => {
    const ctx = await setup()
    try {
      const extra = defaultFakeAccounts()[0]
      ctx.fake.state.accounts.set('new-key', {
        ...extra,
        token: 'new-key',
        workspaceId: 'wrk_new',
        workspaceName: 'New Workspace',
        identity: 'new@example.com',
        keyId: 'sk_new',
        keyPrefix: 'oc_sk_new',
      })

      const noConfirm = await ctx.call('POST', '/api/accounts', { body: { label: 'New', apiKey: 'new-key' } })
      expect(noConfirm.status).toBe(400)
      const added = await ctx.call('POST', '/api/accounts', { body: { name: 'New Account', apiKey: 'new-key' }, headers: CONFIRM })
      expect(added.status).toBe(200)
      expect(added.json.item).toMatchObject({ name: 'New Account', label: 'New Account', workspaceName: 'New Workspace', identity: 'new@example.com' })
      expect(added.text).not.toContain('new-key')
      const newId = added.json.item.credentialId as string
      expect(JSON.parse(fs.readFileSync(path.join(ctx.dataDir, 'accounts.json'), 'utf8')).accounts.some((a: any) => a.apiKey === 'new-key')).toBe(true)

      const dup = await ctx.call('POST', '/api/accounts', { body: { apiKey: 'new-key' }, headers: CONFIRM })
      expect(dup.status).toBe(409)
      const invalid = await ctx.call('POST', '/api/accounts', { body: { apiKey: 'unknown-key' }, headers: CONFIRM })
      expect(invalid.status).toBe(400)
      expect(invalid.json.error).toContain('API key 校验失败')
      const empty = await ctx.call('POST', '/api/accounts', { body: { apiKey: '' }, headers: CONFIRM })
      expect(empty.status).toBe(400)

      const patchNoConfirm = await ctx.call('PATCH', `/api/accounts/${newId}`, { body: { label: 'X' } })
      expect(patchNoConfirm.status).toBe(400)
      const patched = await ctx.call('PATCH', `/api/accounts/${newId}`, { body: { name: 'Renamed Account' }, headers: CONFIRM })
      expect(patched.status).toBe(200)
      expect(patched.json.item.name).toBe('Renamed Account')
      expect(patched.json.item.label).toBe('Renamed Account')
      const listed = await ctx.call('GET', '/api/accounts')
      expect((listed.json.items as any[]).find((i) => i.credentialId === newId).name).toBe('Renamed Account')

      const delNoConfirm = await ctx.call('DELETE', `/api/accounts/${newId}`)
      expect(delNoConfirm.status).toBe(400)
      const deleted = await ctx.call('DELETE', `/api/accounts/${newId}`, { headers: CONFIRM })
      expect(deleted.status).toBe(200)
      const after = await ctx.call('GET', '/api/accounts')
      expect((after.json.items as any[]).some((i) => i.credentialId === newId)).toBe(false)
      expect(JSON.parse(fs.readFileSync(path.join(ctx.dataDir, 'accounts.json'), 'utf8')).accounts.some((a: any) => a.apiKey === 'new-key')).toBe(false)

      const activate = await ctx.call('POST', '/api/accounts/acct-1/activate', { headers: CONFIRM })
      expect(activate.status).toBe(400)
      expect(activate.json.error).toContain('不支持切换')
    } finally {
      await ctx.close()
    }
  })

  it('treats env-provided keys as read-only accounts', async () => {
    const ctx = await setup({ accounts: [], env: { OCW_CONSOLE_API_KEY: 'readonly-key-1' } })
    try {
      const res = await ctx.call('GET', '/api/accounts')
      expect(res.status).toBe(200)
      const items = res.json.items as any[]
      expect(items).toHaveLength(1)
      expect(items[0]).toMatchObject({ source: 'env', workspaceName: 'Workspace One', readonly: true })
      const id = items[0].credentialId as string
      const patch = await ctx.call('PATCH', `/api/accounts/${encodeURIComponent(id)}`, { body: { label: 'X' }, headers: CONFIRM })
      expect(patch.status).toBe(400)
      const del = await ctx.call('DELETE', `/api/accounts/${encodeURIComponent(id)}`, { headers: CONFIRM })
      expect(del.status).toBe(400)
    } finally {
      await ctx.close()
    }
  })

  it('refreshes quotas per account, derives statuses, records alerts and dedupes windows', async () => {
    const ctx = await setup()
    try {
      const res = await ctx.call('POST', '/api/quotas/refresh')
      expect(res.status).toBe(200)
      expect(res.json.pollIntervalMs).toBe(45000)
      expect(res.json.staleAfterMs).toBe(135000)
      const byId = Object.fromEntries((res.json.items as any[]).map((i) => [i.credentialId, i]))

      expect(byId['acct-1'].snapshot).toMatchObject({ source: 'official', status: 'healthy', error: null })
      const oneMeters = byId['acct-1'].snapshot.meters as any[]
      expect(oneMeters.slice(0, 3).map((m) => [m.key, m.percent])).toEqual([
        ['rolling_5h', 10],
        ['weekly', 20],
        ['monthly', 30],
      ])
      const budgetMeter = oneMeters.find((m) => m.key === 'budget:b1')
      expect(budgetMeter.percent).toBeCloseTo(36, 5)
      expect(byId['acct-1'].snapshot.budgets).toEqual([expect.objectContaining({ id: 'b1', limit: 50, spent: 18, currency: 'USD' })])

      expect(byId['acct-2'].snapshot.status).toBe('critical')
      expect((byId['acct-2'].snapshot.meters as any[]).map((m) => m.percent)).toEqual([40, 50, 96])
      expect(byId['acct-2'].snapshot.budgets).toEqual([])
      expect(byId['acct-3'].snapshot.status).toBe('healthy')
      expect(byId['acct-exp'].snapshot.status).toBe('unknown')
      expect(byId['acct-exp'].snapshot.error).toContain('凭证失效')
      expect(byId['acct-exp'].snapshot.error).toContain('过期')

      for (const secret of FAKE_SECRETS) expect(res.text).not.toContain(secret)

      const events1 = await ctx.call('GET', '/api/alerts/events?limit=50')
      const critical = (events1.json.items as any[]).find((e) => e.credentialId === 'acct-2' && e.meterKey === 'monthly')
      expect(critical).toMatchObject({ severity: 'critical', threshold: 95, value: 96, source: 'official', label: 'Two' })
      const countBefore = (events1.json.items as any[]).length
      expect(countBefore).toBeGreaterThanOrEqual(1)

      const res2 = await ctx.call('POST', '/api/quotas/refresh')
      expect(res2.status).toBe(200)
      const events2 = await ctx.call('GET', '/api/alerts/events?limit=50')
      expect((events2.json.items as any[]).length).toBe(countBefore)

      const health = await ctx.call('GET', '/api/health')
      expect(health.status).toBe(200)
      expect(health.json).toMatchObject({ ok: true, mode: 'console-api-key', accounts: { total: 4, withWorkspace: 3 } })
    } finally {
      await ctx.close()
    }
  })

  it('serves cached quotas and computes stale from fetchedAt and poll interval', async () => {
    const ctx = await setup()
    try {
      await ctx.call('POST', '/api/quotas/refresh')
      const cached = await ctx.call('GET', '/api/quotas')
      expect(cached.status).toBe(200)
      const before = (cached.json.items as any[]).find((i) => i.credentialId === 'acct-1')
      expect(before.stale).toBe(false)
      expect(before.snapshot.fetchedAt).toEqual(expect.any(Number))

      const old = Date.now() - 200000
      ctx.wb.db.prepare('UPDATE quota_snapshot SET fetched_at = ? WHERE credential_id = ?').run(old, 'acct-1')
      const staleRes = await ctx.call('GET', '/api/quotas')
      expect((staleRes.json.items as any[]).find((i) => i.credentialId === 'acct-1').stale).toBe(true)
    } finally {
      await ctx.close()
    }
  })

  it('aggregates official usage across workspaces (deduped) with range validation', async () => {
    const ctx = await setup()
    try {
      ctx.fake.state.requestLog.length = 0
      const res = await ctx.call('GET', '/api/usage?range=7d')
      expect(res.status).toBe(200)
      expect(res.json).toMatchObject({ range: '7d', label: '官方用量', available: true, error: null })
      expect(res.json.totals.requests).toBe(20)
      expect(res.json.totals.cost).toBeCloseTo(1.25, 6)
      expect(res.json.totals.tokens).toEqual({ input: 1900, output: 370, reasoning: 0, cacheRead: 600, cacheWrite: 10, total: 2880 })
      const go = (res.json.providers as any[]).find((p) => p.providerId === 'opencode-go')
      expect(go).toMatchObject({ requests: 18, lastModelId: 'model-a' })
      expect(go.cost).toBeCloseTo(1.05, 6)
      expect(go.models.map((m: any) => m.modelId).sort()).toEqual(['model-a', 'model-c'])
      expect((res.json.providers as any[]).find((p) => p.providerId === 'opencode').requests).toBe(2)
      const exportReqs = ctx.fake.state.requestLog.filter((r) => r.path === '/console/api/v2/usage/export')
      expect(exportReqs).toHaveLength(2)
      for (const secret of FAKE_SECRETS) expect(res.text).not.toContain(secret)

      expect((await ctx.call('GET', '/api/usage?range=30d')).status).toBe(200)
      expect((await ctx.call('GET', '/api/usage?range=24h')).status).toBe(400)
    } finally {
      await ctx.close()
    }
  })

  it('returns readable unavailable usage state when the key lacks usage permission', async () => {
    const ctx = await setup({ accounts: [{ id: 'acct-noperm', label: 'NoPerm', apiKey: 'no-usage-perm-key' }] })
    try {
      const res = await ctx.call('GET', '/api/usage?range=7d')
      expect(res.status).toBe(200)
      expect(res.json).toMatchObject({ available: false })
      expect(res.json.error).toContain('无权限导出用量')
      expect(res.json.providers).toEqual([])
    } finally {
      await ctx.close()
    }
  })

  it('accepts remote Host headers and rejects cross-site Origin', async () => {
    const ctx = await setup()
    try {
      // Host is no longer restricted to loopback, so remote hosts work for public and authenticated requests.
      const remoteHealth = await call(ctx.wb, 'GET', '/api/health', { url: 'http://192.168.1.20:4310/api/health' })
      expect(remoteHealth.status).toBe(200)
      expect(remoteHealth.json).toEqual({ ok: true, version: '0.1.0', now: expect.any(Number) })
      const remoteAccounts = await call(ctx.wb, 'GET', '/api/accounts', {
        url: 'http://192.168.1.20:4310/api/accounts',
        headers: { cookie: ctx.cookie },
      })
      expect(remoteAccounts.status).toBe(200)
      const sameOriginRemote = await call(ctx.wb, 'GET', '/api/health', {
        url: 'https://ocw.example.com/api/health',
        headers: { origin: 'https://ocw.example.com' },
      })
      expect(sameOriginRemote.status).toBe(200)

      // Cross-site Origin is rejected even on public endpoints.
      expect((await call(ctx.wb, 'GET', '/api/health', { headers: { origin: 'http://evil.example' } })).status).toBe(403)
      expect((await call(ctx.wb, 'GET', '/api/health', { headers: { origin: 'not-a-url' } })).status).toBe(403)
      expect((await call(ctx.wb, 'GET', '/api/health', { headers: { origin: 'http://127.0.0.1:4310' } })).status).toBe(200)
      expect((await call(ctx.wb, 'GET', '/api/health', { url: 'http://192.168.1.20:4310/api/health', headers: { origin: 'http://192.168.1.20:9999' } })).status).toBe(403)

      // Unauthenticated protected API with a remote Host is still rejected by auth (401, not 403).
      expect((await call(ctx.wb, 'GET', '/api/events', { url: 'http://evil.example/api/events' })).status).toBe(401)
    } finally {
      await ctx.close()
    }
  })

  it('validates settings and alert rules updates', async () => {
    const ctx = await setup()
    try {
      expect((await ctx.call('GET', '/api/settings')).json).toEqual({ pollIntervalMs: 45000, notifyEnabled: true, debugRawSnapshots: false })
      const updated = await ctx.call('PUT', '/api/settings', { body: { pollIntervalMs: 60000, notifyEnabled: false, debugRawSnapshots: true } })
      expect(updated.status).toBe(200)
      expect(updated.json).toEqual({ pollIntervalMs: 60000, notifyEnabled: false, debugRawSnapshots: true })
      expect((await ctx.call('PUT', '/api/settings', { body: { pollIntervalMs: 1000 } })).status).toBe(400)
      expect((await ctx.call('PUT', '/api/settings', { body: { notifyEnabled: 'yes' } })).status).toBe(400)

      expect((await ctx.call('GET', '/api/alerts/rules')).json.items).toHaveLength(2)
      const replaced = await ctx.call('PUT', '/api/alerts/rules', {
        body: { rules: [{ credentialId: null, meterKey: 'monthly', threshold: 50, severity: 'warning', enabled: true }] },
      })
      expect(replaced.status).toBe(200)
      expect(replaced.json.items).toHaveLength(1)
      expect(replaced.json.items[0]).toMatchObject({ meterKey: 'monthly', threshold: 50, severity: 'warning', enabled: true })
      expect((await ctx.call('PUT', '/api/alerts/rules', { body: { rules: [{ meterKey: '*', threshold: 101, severity: 'warning' }] } })).status).toBe(400)
      expect((await ctx.call('PUT', '/api/alerts/rules', { body: {} })).status).toBe(400)
    } finally {
      await ctx.close()
    }
  })

  it('keeps API keys out of API responses, SPA/static files and workbench.db', async () => {
    const ctx = await setup()
    try {
      await ctx.call('GET', '/api/accounts')
      const refresh = await ctx.call('POST', '/api/quotas/refresh')
      const events = await ctx.call('GET', '/api/alerts/events?limit=100')
      const quotas = await ctx.call('GET', '/api/quotas')
      const usage = await ctx.call('GET', '/api/usage?range=7d')
      for (const text of [refresh.text, events.text, quotas.text, usage.text]) {
        for (const secret of FAKE_SECRETS) expect(text).not.toContain(secret)
      }
      ctx.wb.db.pragma('wal_checkpoint(FULL)')
      const dbBytes = fs.readFileSync(path.join(ctx.dataDir, 'workbench.db'))
      for (const secret of FAKE_SECRETS) expect(dbBytes.includes(Buffer.from(secret))).toBe(false)

      const tables = ctx.wb.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]
      for (const { name } of tables) {
        const cols = ctx.wb.db.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]
        const suspicious = cols.filter((c) => /secret|token|password|api_key|apikey|^key$/i.test(c.name) && !(name === 'setting' && c.name === 'key'))
        expect(suspicious, `${name} columns`).toEqual([])
      }

      const viaStatic = await ctx.call('GET', '/accounts.json')
      for (const secret of FAKE_SECRETS) expect(viaStatic.text).not.toContain(secret)
      const accountsFile = fs.readFileSync(path.join(ctx.dataDir, 'accounts.json'), 'utf8')
      expect(accountsFile).toContain('readonly-key-1')

      const rawRows = ctx.wb.db.prepare('SELECT raw_json FROM quota_snapshot WHERE raw_json IS NOT NULL').all() as { raw_json: string }[]
      for (const row of rawRows) for (const secret of FAKE_SECRETS) expect(row.raw_json).not.toContain(secret)
    } finally {
      await ctx.close()
    }
  })

  it('restores cached snapshots after restart', async () => {
    const dir = tempDir()
    const dataDir = path.join(dir, 'data')
    const fake = await startFakeConsoleApi()
    writeAccountsConfig(dataDir, [{ id: 'acct-2', label: 'Two', apiKey: 'readonly-key-2' }])
    const cfg = {
      dataDir,
      consoleBaseUrl: `${fake.url}/console`,
      goBaseUrl: fake.url,
      pollIntervalMs: 45000,
      requestTimeoutMs: 5000,
      webDistDir: path.resolve('dist/web'),
    }
    const wb1 = createWorkbench({ config: defaultConfig(cfg) })
    let cookie = ''
    try {
      cookie = await createTestAdmin(wb1)
      await call(wb1, 'POST', '/api/quotas/refresh', { headers: { cookie } })
    } finally {
      await wb1.close()
    }
    const wb2 = createWorkbench({ config: defaultConfig(cfg) })
    try {
      const r2 = await call(wb2, 'GET', '/api/quotas', { headers: { cookie } })
      expect(r2.status).toBe(200)
      const item = (r2.json.items as any[]).find((i) => i.credentialId === 'acct-2')
      expect(item.snapshot.meters.find((m: any) => m.key === 'monthly').percent).toBe(96)
    } finally {
      await wb2.close()
      await fake.close()
    }
  })

  it('streams SSE events including hello and quota.updated', async () => {
    const ctx = await setup()
    let port = 0
    const server = serve({ fetch: ctx.wb.app.fetch, hostname: '127.0.0.1', port: 0 }, (info) => {
      port = info.port
    })
    try {
      await new Promise((resolve) => setTimeout(resolve, 50))
      const controller = new AbortController()
      const res = await fetch(`http://127.0.0.1:${port}/api/events`, { headers: { cookie: ctx.cookie }, signal: controller.signal })
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/event-stream')
      const reader = res.body!.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      const readUntil = async (needle: string, timeoutMs = 5000) => {
        const started = Date.now()
        while (!buffer.includes(needle)) {
          if (Date.now() - started > timeoutMs) throw new Error(`timeout waiting for ${needle}; got: ${buffer.slice(0, 500)}`)
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
        }
      }
      await readUntil('event: hello')
      const refreshPromise = fetch(`http://127.0.0.1:${port}/api/quotas/refresh`, { method: 'POST', headers: { cookie: ctx.cookie } })
      await readUntil('event: quota.updated')
      await readUntil('acct-1')
      expect(buffer).toContain('acct-1')
      expect((await refreshPromise).status).toBe(200)
      controller.abort()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    } finally {
      await ctx.close()
    }
  })
})
