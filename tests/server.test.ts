import { describe, expect, it } from 'vitest'
import path from 'node:path'
import fs from 'node:fs'
import { serve } from '@hono/node-server'
import { defaultConfig } from '../src/core/config'
import { createWorkbench, type Workbench } from '../src/server/workbench'
import { FAKE_SECRETS, makeAssistantMessage, makeDefaultCredentials, seedOpencodeDb, startFakeOpencode, startFakeQuota, tempDir, type FakeOpencodeOptions } from './helpers'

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

async function setup(opts: { opencodeDbPath?: string; fakeOpts?: Partial<FakeOpencodeOptions>; cliRunner?: (args: string[]) => Promise<void> } = {}) {
  const dir = tempDir()
  const dirs = { dataDir: `${dir}/data`, stateDir: `${dir}/state`, opencodeDataDir: `${dir}/opencode` }
  const quota = await startFakeQuota()
  const fakeOc = await startFakeOpencode({
    credentials: makeDefaultCredentials(quota.url),
    envConnections: [{ integrationId: 'dth', name: 'DTH_API_KEY' }],
    ...opts.fakeOpts,
  })
  const config = defaultConfig({
    dataDir: dirs.dataDir,
    opencodeStateDir: dirs.stateDir,
    opencodeDataDir: dirs.opencodeDataDir,
    opencodeDbPath: opts.opencodeDbPath ?? `${dirs.opencodeDataDir}/opencode.db`,
    opencodeBaseUrl: fakeOc.url,
    consoleBaseUrl: `${quota.url}/console`,
    goBaseUrl: quota.url,
    pollIntervalMs: 45000,
    requestTimeoutMs: 5000,
    webDistDir: path.resolve('dist/web'),
  })
  const wb = createWorkbench({ config, bridgeOptions: opts.cliRunner ? { cliRunner: opts.cliRunner } : undefined })
  return {
    wb,
    fakeOc,
    quota,
    dirs,
    close: async () => {
      await wb.close()
      await fakeOc.close()
      await quota.close()
    },
  }
}

describe('HTTP API', () => {
  it('discovers accounts including env readonly and never leaks secrets', async () => {
    const ctx = await setup()
    try {
      const res = await call(ctx.wb, 'GET', '/api/accounts')
      expect(res.status).toBe(200)
      const items = res.json.items as any[]
      const ids = items.map((i) => i.credentialId)
      expect(ids).toEqual(expect.arrayContaining(['cred-go-1', 'cred-go-2', 'cred-console', 'cred-api-key', 'cred-ds', 'env:dth:DTH_API_KEY']))
      const env = items.find((i) => i.credentialId === 'env:dth:DTH_API_KEY')
      expect(env).toMatchObject({ integrationId: 'dth', label: 'DTH_API_KEY', credentialType: 'environment', active: false, readonly: true })
      for (const item of items) {
        expect(item).toEqual(
          expect.objectContaining({
            credentialId: expect.any(String),
            integrationId: expect.any(String),
            label: expect.any(String),
            credentialType: expect.any(String),
            active: expect.any(Boolean),
            firstSeenAt: expect.any(Number),
            lastSeenAt: expect.any(Number),
          }),
        )
      }
      const sync = await call(ctx.wb, 'POST', '/api/accounts/sync')
      expect(sync.status).toBe(200)
      for (const secret of FAKE_SECRETS) {
        expect(res.text).not.toContain(secret)
        expect(sync.text).not.toContain(secret)
      }
    } finally {
      await ctx.close()
    }
  })

  it('refreshes quotas per account, derives statuses, records alerts and dedupes windows', async () => {
    const ctx = await setup()
    try {
      const res = await call(ctx.wb, 'POST', '/api/quotas/refresh')
      expect(res.status).toBe(200)
      expect(res.json.pollIntervalMs).toBe(45000)
      expect(res.json.staleAfterMs).toBe(135000)
      const byId = Object.fromEntries((res.json.items as any[]).map((i) => [i.credentialId, i]))

      expect(byId['cred-go-1'].supported).toBe(true)
      expect(byId['cred-go-1'].snapshot).toMatchObject({ source: 'official', status: 'healthy', error: null })
      expect(byId['cred-go-1'].snapshot.meters.map((m: any) => [m.key, m.percent])).toEqual([
        ['rolling_5h', 10],
        ['weekly', 20],
        ['monthly', 30],
      ])

      expect(byId['cred-go-2'].snapshot.status).toBe('critical')
      expect(byId['cred-go-2'].snapshot.meters.map((m: any) => m.percent)).toEqual([40, 50, 96])

      const consoleSnap = byId['cred-console'].snapshot
      expect(consoleSnap.status).toBe('healthy')
      expect(consoleSnap.budgets).toEqual([expect.objectContaining({ id: 'b1', limit: 50, spent: 18, currency: 'USD' })])
      const consoleMeters = Object.fromEntries(consoleSnap.meters.map((m: any) => [m.key, m.percent]))
      expect(consoleMeters.rolling_5h).toBe(5)
      expect(consoleMeters.weekly).toBe(10)
      expect(consoleMeters.monthly).toBe(15)
      expect(consoleMeters['budget:b1']).toBeCloseTo(36, 5)

      expect(byId['cred-go-exp'].snapshot.status).toBe('unknown')
      expect(byId['cred-go-exp'].snapshot.error).toContain('凭证失效')
      expect(byId['cred-go-exp'].snapshot.error).toContain('过期')
      expect(byId['cred-api-key'].snapshot.status).toBe('unknown')
      expect(byId['cred-api-key'].snapshot.error).toContain('凭证失效')
      expect(byId['cred-ds']).toMatchObject({ supported: false, snapshot: null })
      expect(byId['env:dth:DTH_API_KEY']).toMatchObject({ supported: false, snapshot: null, stale: false })
      for (const secret of FAKE_SECRETS) expect(res.text).not.toContain(secret)

      const events1 = await call(ctx.wb, 'GET', '/api/alerts/events?limit=50')
      expect(events1.status).toBe(200)
      const critical = (events1.json.items as any[]).find((e) => e.credentialId === 'cred-go-2' && e.meterKey === 'monthly')
      expect(critical).toMatchObject({
        severity: 'critical',
        threshold: 95,
        value: 96,
        source: 'official',
        integrationId: 'opencode-go',
        label: 'Go Two',
      })
      const countBefore = (events1.json.items as any[]).length
      expect(countBefore).toBeGreaterThanOrEqual(1)

      // second refresh in same reset window must not duplicate alerts
      const res2 = await call(ctx.wb, 'POST', '/api/quotas/refresh')
      expect(res2.status).toBe(200)
      const events2 = await call(ctx.wb, 'GET', '/api/alerts/events?limit=50')
      expect((events2.json.items as any[]).length).toBe(countBefore)
    } finally {
      await ctx.close()
    }
  })

  it('serves cached quotas and computes stale from fetchedAt and poll interval', async () => {
    const ctx = await setup()
    try {
      await call(ctx.wb, 'POST', '/api/quotas/refresh')
      const cached = await call(ctx.wb, 'GET', '/api/quotas')
      expect(cached.status).toBe(200)
      const before = (cached.json.items as any[]).find((i) => i.credentialId === 'cred-go-1')
      expect(before.stale).toBe(false)
      expect(before.snapshot.fetchedAt).toEqual(expect.any(Number))

      const old = Date.now() - 200000
      ctx.wb.db.prepare('UPDATE quota_snapshot SET fetched_at = ? WHERE credential_id = ?').run(old, 'cred-go-1')
      const staleRes = await call(ctx.wb, 'GET', '/api/quotas')
      const after = (staleRes.json.items as any[]).find((i) => i.credentialId === 'cred-go-1')
      expect(after.stale).toBe(true)
    } finally {
      await ctx.close()
    }
  })

  it('enforces confirm header and performs activate/rename/delete via opencode API', async () => {
    const ctx = await setup()
    try {
      await call(ctx.wb, 'GET', '/api/accounts')
      const noConfirm = await call(ctx.wb, 'POST', '/api/accounts/cred-go-2/activate')
      expect(noConfirm.status).toBe(400)
      expect(ctx.fakeOc.state.callLog.some((c) => c.path === '/api/credential/cred-go-2/activate')).toBe(false)

      const activated = await call(ctx.wb, 'POST', '/api/accounts/cred-go-2/activate', { headers: { 'x-ocw-confirm': 'true' } })
      expect(activated.status).toBe(200)
      expect(activated.json.ok).toBe(true)
      expect(ctx.fakeOc.state.credentials.find((c) => c.id === 'cred-go-2')?.active).toBe(true)
      expect(ctx.fakeOc.state.credentials.find((c) => c.id === 'cred-go-1')?.active).toBe(false)
      const accounts = await call(ctx.wb, 'GET', '/api/accounts')
      expect((accounts.json.items as any[]).find((i) => i.credentialId === 'cred-go-2').active).toBe(true)

      const patchNoConfirm = await call(ctx.wb, 'PATCH', '/api/accounts/cred-go-2', { body: { label: 'X' } })
      expect(patchNoConfirm.status).toBe(400)
      const patched = await call(ctx.wb, 'PATCH', '/api/accounts/cred-go-2', { body: { label: 'Go Two Renamed' }, headers: { 'x-ocw-confirm': 'true' } })
      expect(patched.status).toBe(200)
      expect(patched.json.item.label).toBe('Go Two Renamed')
      expect(ctx.fakeOc.state.credentials.find((c) => c.id === 'cred-go-2')?.label).toBe('Go Two Renamed')

      const invalidLabel = await call(ctx.wb, 'PATCH', '/api/accounts/cred-go-2', { body: { label: '   ' }, headers: { 'x-ocw-confirm': 'true' } })
      expect(invalidLabel.status).toBe(400)
      const envPatch = await call(ctx.wb, 'PATCH', '/api/accounts/env%3Adth%3ADTH_API_KEY', { body: { label: 'X' }, headers: { 'x-ocw-confirm': 'true' } })
      expect(envPatch.status).toBe(400)
      const unknownPatch = await call(ctx.wb, 'PATCH', '/api/accounts/nope', { body: { label: 'X' }, headers: { 'x-ocw-confirm': 'true' } })
      expect(unknownPatch.status).toBe(404)

      const delNoConfirm = await call(ctx.wb, 'DELETE', '/api/accounts/cred-go-exp')
      expect(delNoConfirm.status).toBe(400)
      const deleted = await call(ctx.wb, 'DELETE', '/api/accounts/cred-go-exp', { headers: { 'x-ocw-confirm': 'true' } })
      expect(deleted.status).toBe(200)
      expect(ctx.fakeOc.state.credentials.some((c) => c.id === 'cred-go-exp')).toBe(false)
      const envDel = await call(ctx.wb, 'DELETE', '/api/accounts/env%3Adth%3ADTH_API_KEY', { headers: { 'x-ocw-confirm': 'true' } })
      expect(envDel.status).toBe(400)
    } finally {
      await ctx.close()
    }
  })

  it('returns readable 502 on activate failure and leaves state unchanged', async () => {
    const ctx = await setup({
      fakeOpts: { failActivate: true },
      cliRunner: async () => {
        throw new Error('cli unavailable')
      },
    })
    try {
      await call(ctx.wb, 'GET', '/api/accounts')
      const res = await call(ctx.wb, 'POST', '/api/accounts/cred-go-2/activate', { headers: { 'x-ocw-confirm': 'true' } })
      expect(res.status).toBe(502)
      expect(res.json.error).toContain('切换失败')
      expect(ctx.fakeOc.state.credentials.find((c) => c.id === 'cred-go-1')?.active).toBe(true)
      expect(ctx.fakeOc.state.credentials.find((c) => c.id === 'cred-go-2')?.active).toBe(false)
    } finally {
      await ctx.close()
    }
  })

  it('rejects foreign Host/Origin and accepts local requests', async () => {
    const ctx = await setup()
    try {
      const evilHost = await call(ctx.wb, 'GET', '/api/health', { url: 'http://evil.example/api/health' })
      expect(evilHost.status).toBe(403)
      const evilOrigin = await call(ctx.wb, 'GET', '/api/health', { headers: { origin: 'http://evil.example' } })
      expect(evilOrigin.status).toBe(403)
      const badOrigin = await call(ctx.wb, 'GET', '/api/health', { headers: { origin: 'not-a-url' } })
      expect(badOrigin.status).toBe(403)
      const localOrigin = await call(ctx.wb, 'GET', '/api/health', { headers: { origin: 'http://127.0.0.1:4310' } })
      expect(localOrigin.status).toBe(200)
      expect(localOrigin.json.ok).toBe(true)
      expect(localOrigin.json.opencode).toMatchObject({ connected: true, version: '2.6.6' })
      const sseEvil = await call(ctx.wb, 'GET', '/api/events', { url: 'http://evil.example/api/events' })
      expect(sseEvil.status).toBe(403)
    } finally {
      await ctx.close()
    }
  })

  it('gets and updates settings and alert rules with validation', async () => {
    const ctx = await setup()
    try {
      const settings = await call(ctx.wb, 'GET', '/api/settings')
      expect(settings.status).toBe(200)
      expect(settings.json).toEqual({ pollIntervalMs: 45000, notifyEnabled: true, debugRawSnapshots: false })

      const updated = await call(ctx.wb, 'PUT', '/api/settings', { body: { pollIntervalMs: 60000, notifyEnabled: false, debugRawSnapshots: true } })
      expect(updated.status).toBe(200)
      expect(updated.json).toEqual({ pollIntervalMs: 60000, notifyEnabled: false, debugRawSnapshots: true })
      expect((await call(ctx.wb, 'GET', '/api/settings')).json).toEqual({ pollIntervalMs: 60000, notifyEnabled: false, debugRawSnapshots: true })
      expect((await call(ctx.wb, 'PUT', '/api/settings', { body: { pollIntervalMs: 1000 } })).status).toBe(400)
      expect((await call(ctx.wb, 'PUT', '/api/settings', { body: { notifyEnabled: 'yes' } })).status).toBe(400)

      const rules = await call(ctx.wb, 'GET', '/api/alerts/rules')
      expect(rules.json.items).toHaveLength(2)
      const replaced = await call(ctx.wb, 'PUT', '/api/alerts/rules', {
        body: { rules: [{ credentialId: null, meterKey: 'monthly', threshold: 50, severity: 'warning', enabled: true }] },
      })
      expect(replaced.status).toBe(200)
      expect(replaced.json.items).toHaveLength(1)
      expect(replaced.json.items[0]).toMatchObject({ meterKey: 'monthly', threshold: 50, severity: 'warning', enabled: true })
      expect((await call(ctx.wb, 'GET', '/api/alerts/rules')).json.items).toHaveLength(1)
      expect((await call(ctx.wb, 'PUT', '/api/alerts/rules', { body: { rules: [{ meterKey: '*', threshold: 101, severity: 'warning' }] } })).status).toBe(400)
      expect((await call(ctx.wb, 'PUT', '/api/alerts/rules', { body: { rules: [{ meterKey: '*', threshold: 50, severity: 'urgent' }] } })).status).toBe(400)
      expect((await call(ctx.wb, 'PUT', '/api/alerts/rules', { body: {} })).status).toBe(400)
    } finally {
      await ctx.close()
    }
  })

  it('serves local usage stats with range validation and empty/missing states', async () => {
    const dir = tempDir()
    const dbPath = `${dir}/opencode.db`
    const now = Date.now()
    seedOpencodeDb(dbPath, {
      messages: [
        { id: 'm1', time: now - 3600_000, data: makeAssistantMessage({ providerID: 'opencode-go', modelID: 'model-a', cost: 0.12, input: 100, output: 20, reasoning: 5, cacheRead: 50, cacheWrite: 10 }) },
        { id: 'm2', time: now - 3 * 86400_000, data: makeAssistantMessage({ providerID: 'deepseek', modelID: 'ds', cost: 0.05, input: 10, output: 5 }) },
      ],
    })
    const ctx = await setup({ opencodeDbPath: dbPath })
    try {
      const r24 = await call(ctx.wb, 'GET', '/api/usage/local?range=24h')
      expect(r24.status).toBe(200)
      expect(r24.json).toMatchObject({ range: '24h', label: '本地统计', available: true, error: null })
      expect(r24.json.totals.requests).toBe(1)
      expect(r24.json.providers).toHaveLength(1)
      expect(r24.json.providers[0]).toMatchObject({ providerId: 'opencode-go', requests: 1, lastModelId: 'model-a' })

      const r7 = await call(ctx.wb, 'GET', '/api/usage/local?range=7d')
      expect(r7.json.totals.requests).toBe(2)
      expect((await call(ctx.wb, 'GET', '/api/usage/local?range=1y')).status).toBe(400)

      const missing = await setup({ opencodeDbPath: `${dir}/does-not-exist.db` })
      try {
        const res = await call(missing.wb, 'GET', '/api/usage/local?range=7d')
        expect(res.status).toBe(200)
        expect(res.json.available).toBe(false)
        expect(res.json.providers).toEqual([])
        expect(res.json.error).toBeTruthy()
      } finally {
        await missing.close()
      }
    } finally {
      await ctx.close()
    }
  })

  it('never persists or returns fake secret values and uses no secret-bearing columns', async () => {
    const ctx = await setup()
    try {
      await call(ctx.wb, 'GET', '/api/accounts')
      const refresh = await call(ctx.wb, 'POST', '/api/quotas/refresh')
      const events = await call(ctx.wb, 'GET', '/api/alerts/events?limit=100')
      const quotas = await call(ctx.wb, 'GET', '/api/quotas')
      for (const text of [refresh.text, events.text, quotas.text]) {
        for (const secret of FAKE_SECRETS) expect(text).not.toContain(secret)
      }
      ctx.wb.db.pragma('wal_checkpoint(FULL)')
      const dbBytes = fs.readFileSync(ctx.wb.config.dbPath)
      for (const secret of FAKE_SECRETS) {
        expect(dbBytes.includes(Buffer.from(secret))).toBe(false)
      }
      const tables = ctx.wb.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]
      for (const { name } of tables) {
        const cols = ctx.wb.db.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]
        const suspicious = cols.filter((c) => /secret|token|password|access|refresh/i.test(c.name) || (c.name.toLowerCase() === 'key' && name !== 'setting'))
        expect(suspicious, `${name} columns`).toEqual([])
      }
      const settingRows = ctx.wb.db.prepare('SELECT key, value FROM setting').all() as { key: string; value: string }[]
      expect(settingRows.map((r) => r.key).sort()).toEqual(['debug_raw_snapshots', 'notify_enabled', 'poll_interval_ms'])
      for (const row of settingRows) for (const secret of FAKE_SECRETS) expect(row.value).not.toContain(secret)

      const rawRows = ctx.wb.db.prepare('SELECT raw_json FROM quota_snapshot WHERE raw_json IS NOT NULL').all() as { raw_json: string }[]
      for (const row of rawRows) for (const secret of FAKE_SECRETS) expect(row.raw_json).not.toContain(secret)
    } finally {
      await ctx.close()
    }
  })

  it('restores cached snapshots after restart', async () => {
    const dir = tempDir()
    const quota = await startFakeQuota()
    const fakeOc = await startFakeOpencode({ credentials: makeDefaultCredentials(quota.url) })
    const baseConfig = {
      opencodeStateDir: `${dir}/state`,
      opencodeDataDir: `${dir}/opencode`,
      opencodeDbPath: `${dir}/opencode/opencode.db`,
      opencodeBaseUrl: fakeOc.url,
      consoleBaseUrl: `${quota.url}/console`,
      goBaseUrl: quota.url,
      pollIntervalMs: 45000,
      requestTimeoutMs: 5000,
      webDistDir: path.resolve('dist/web'),
    }
    const wb1 = createWorkbench({ config: defaultConfig({ ...baseConfig, dataDir: `${dir}/data` }) })
    let cachedValue = 0
    try {
      await call(wb1, 'POST', '/api/quotas/refresh')
      const r1 = await call(wb1, 'GET', '/api/quotas')
      cachedValue = (r1.json.items as any[]).find((i) => i.credentialId === 'cred-go-2').snapshot.meters.find((m: any) => m.key === 'monthly').percent
      expect(cachedValue).toBe(96)
    } finally {
      await wb1.close()
    }
    const wb2 = createWorkbench({ config: defaultConfig({ ...baseConfig, dataDir: `${dir}/data` }) })
    try {
      const r2 = await call(wb2, 'GET', '/api/quotas')
      expect(r2.status).toBe(200)
      const item = (r2.json.items as any[]).find((i) => i.credentialId === 'cred-go-2')
      expect(item.snapshot.meters.find((m: any) => m.key === 'monthly').percent).toBe(96)
    } finally {
      await wb2.close()
      await fakeOc.close()
      await quota.close()
    }
  })

  it('streams SSE events including quota.updated and hello frames', async () => {
    const ctx = await setup()
    let port = 0
    const server = serve({ fetch: ctx.wb.app.fetch, hostname: '127.0.0.1', port: 0 }, (info) => {
      port = info.port
    })
    try {
      await new Promise((resolve) => setTimeout(resolve, 50))
      const controller = new AbortController()
      const res = await fetch(`http://127.0.0.1:${port}/api/events`, { signal: controller.signal })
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
      const refreshPromise = fetch(`http://127.0.0.1:${port}/api/quotas/refresh`, { method: 'POST' })
      await readUntil('event: quota.updated')
      await readUntil('cred-go-1')
      expect(buffer).toContain('cred-go-1')
      const refreshRes = await refreshPromise
      expect(refreshRes.status).toBe(200)
      controller.abort()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    } finally {
      await ctx.close()
    }
  })
})
