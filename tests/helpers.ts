import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import Database from 'better-sqlite3'

export function tempDir(prefix = 'ocw-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

export interface HttpServerHandle {
  url: string
  port: number
  close(): Promise<void>
}

export async function startHttpServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void | Promise<void>,
): Promise<HttpServerHandle> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      void Promise.resolve(handler(req, res, Buffer.concat(chunks).toString('utf8'))).catch((error) => {
        if (!res.headersSent) res.statusCode = 500
        res.end(JSON.stringify({ error: String(error) }))
      })
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()))
      }),
  }
}

export function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify(body))
}

// ---------- fake opencode HTTP service ----------

export interface FakeCredential {
  id: string
  integrationID: string
  label: string
  active?: boolean
  value: Record<string, unknown>
}

export interface FakeEnvConnection {
  integrationId: string
  name: string
}

export interface FakeOpencodeOptions {
  credentials: FakeCredential[]
  envConnections?: FakeEnvConnection[]
  password?: string
  failActivate?: boolean
  failRename?: boolean
  failDelete?: boolean
}

export interface FakeOpencodeCall {
  method: string
  path: string
  body?: unknown
}

export interface FakeOpencodeHandle extends HttpServerHandle {
  state: {
    credentials: FakeCredential[]
    callLog: FakeOpencodeCall[]
    failActivate: boolean
    failRename: boolean
    failDelete: boolean
  }
}

export async function startFakeOpencode(opts: FakeOpencodeOptions): Promise<FakeOpencodeHandle> {
  const state: FakeOpencodeHandle['state'] = {
    credentials: opts.credentials.map((c) => ({ ...c, active: Boolean(c.active) })),
    callLog: [],
    failActivate: Boolean(opts.failActivate),
    failRename: Boolean(opts.failRename),
    failDelete: Boolean(opts.failDelete),
  }
  const expectedAuth = opts.password ? `Basic ${Buffer.from(`opencode:${opts.password}`).toString('base64')}` : null

  const handle = await startHttpServer((req, res, body) => {
    const method = req.method ?? 'GET'
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const pathname = url.pathname
    let parsedBody: unknown
    try {
      parsedBody = body ? JSON.parse(body) : undefined
    } catch {
      parsedBody = body
    }
    state.callLog.push({ method, path: pathname, ...(parsedBody !== undefined ? { body: parsedBody } : {}) })

    if (expectedAuth && req.headers.authorization !== expectedAuth) {
      return sendJson(res, 401, { _tag: 'UnauthorizedError', message: 'Authentication required' })
    }
    if (method === 'GET' && pathname === '/api/info') {
      return sendJson(res, 200, { version: '2.6.6', pid: 1234, urls: [handle.url], paths: {} })
    }
    if (method === 'GET' && pathname === '/api/credential') {
      return sendJson(res, 200, {
        data: state.credentials.map((c) => ({
          id: c.id,
          integrationID: c.integrationID,
          label: c.label,
          active: Boolean(c.active),
          value: c.value,
        })),
      })
    }
    if (method === 'GET' && pathname === '/api/integration') {
      const groups = new Map<string, { id: string; name: string; connections: Record<string, unknown>[] }>()
      for (const c of state.credentials) {
        if (!groups.has(c.integrationID)) groups.set(c.integrationID, { id: c.integrationID, name: c.integrationID, connections: [] })
        const methodId = c.value.type === 'oauth' ? 'oauth' : c.value.type === 'key' ? 'key' : String(c.value.type ?? 'unknown')
        groups.get(c.integrationID)!.connections.push({ type: 'credential', id: c.id, label: c.label, method: methodId })
      }
      for (const env of opts.envConnections ?? []) {
        if (!groups.has(env.integrationId)) groups.set(env.integrationId, { id: env.integrationId, name: env.integrationId, connections: [] })
        groups.get(env.integrationId)!.connections.push({ type: 'env', name: env.name })
      }
      return sendJson(res, 200, { data: [...groups.values()] })
    }
    const activate = /^\/api\/credential\/([^/]+)\/activate$/.exec(pathname)
    if (method === 'POST' && activate) {
      if (state.failActivate) return sendJson(res, 500, { message: 'simulated activate failure' })
      const id = decodeURIComponent(activate[1])
      const target = state.credentials.find((c) => c.id === id)
      if (!target) return sendJson(res, 404, { message: 'credential not found' })
      for (const c of state.credentials) {
        if (c.integrationID === target.integrationID) c.active = c.id === id
      }
      return sendJson(res, 200, { ok: true })
    }
    const single = /^\/api\/credential\/([^/]+)$/.exec(pathname)
    if (single) {
      const id = decodeURIComponent(single[1])
      const target = state.credentials.find((c) => c.id === id)
      if (method === 'PATCH') {
        if (state.failRename) return sendJson(res, 500, { message: 'simulated rename failure' })
        if (!target) return sendJson(res, 404, { message: 'credential not found' })
        const nextLabel = (parsedBody as { label?: string })?.label
        if (typeof nextLabel !== 'string' || !nextLabel.trim()) return sendJson(res, 400, { message: 'label required' })
        target.label = nextLabel
        return sendJson(res, 200, { data: { id: target.id, label: target.label } })
      }
      if (method === 'DELETE') {
        if (state.failDelete) return sendJson(res, 500, { message: 'simulated delete failure' })
        if (!target) return sendJson(res, 404, { message: 'credential not found' })
        state.credentials = state.credentials.filter((c) => c.id !== id)
        return sendJson(res, 200, { ok: true })
      }
    }
    return sendJson(res, 404, { message: 'not found' })
  })
  return Object.assign(handle, { state })
}

export function writeServiceJson(stateDir: string, url: string, password?: string, version = '2.6.6'): void {
  fs.mkdirSync(stateDir, { recursive: true })
  fs.writeFileSync(
    path.join(stateDir, 'service.json'),
    JSON.stringify({ id: 'test', version, url, pid: 1234, ...(password ? { password } : {}) }),
    'utf8',
  )
}

// ---------- fake Console / Go quota server ----------

export interface FakeQuotaState {
  budgets: Record<string, unknown>[]
  goUsage: {
    goKey1: Record<string, unknown>
    goKey2: Record<string, unknown>
    goLimited: Record<string, unknown>
    console: Record<string, unknown>
  }
  requestLog: {
    path: string
    authorization: string | null
    orgId: string | null
    goOrgId: string | null
    userAgent: string | null
  }[]
  expiredToken: string
  cfToken: string
  consoleToken: string
  consoleOrgId: string
}

export interface FakeQuotaHandle extends HttpServerHandle {
  state: FakeQuotaState
}

function goUsage(rolling: number, weekly: number, monthly: number, status = 'ok'): Record<string, unknown> {
  return {
    usage: {
      rolling: { status, percent: rolling, resetsAt: '2026-12-29T14:00:00.000Z' },
      weekly: { status: 'ok', percent: weekly, resetsAt: '2027-01-04T00:00:00.000Z' },
      monthly: { status: 'ok', percent: monthly, resetsAt: '2027-01-23T00:00:00.000Z' },
    },
  }
}

export async function startFakeQuota(opts: { budgets?: Record<string, unknown>[] } = {}): Promise<FakeQuotaHandle> {
  const state: FakeQuotaState = {
    budgets: opts.budgets ?? [
      {
        ruleID: 'b1',
        limitDollars: 50,
        spentDollars: 18,
        scope: 'combined',
        per: 'month',
        coverage: 'all',
        models: [],
        vendors: [],
        picked: true,
        shared: false,
        resetsAt: '2027-01-01T00:00:00.000Z',
      },
    ],
    goUsage: {
      goKey1: goUsage(10, 20, 30),
      goKey2: goUsage(40, 50, 96),
      goLimited: {
        usage: {
          rolling: { status: 'rate-limited', percent: 100, resetsAt: '2026-12-29T14:00:00.000Z' },
          weekly: { status: 'ok', percent: 20, resetsAt: '2027-01-04T00:00:00.000Z' },
          monthly: { status: 'ok', percent: 30, resetsAt: '2027-01-23T00:00:00.000Z' },
        },
      },
      console: goUsage(5, 10, 15),
    },
    requestLog: [],
    expiredToken: 'expired-key',
    cfToken: 'cf-key',
    consoleToken: 'console-access-token',
    consoleOrgId: 'wrk_test',
  }

  const cfBody = {
    title: 'Error 1010: Access denied',
    status: 403,
    error_code: 1010,
    error_name: 'browser_signature_banned',
    cloudflare_error: true,
  }

  const handle = await startHttpServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    const auth = req.headers.authorization ?? null
    state.requestLog.push({
      path: pathname,
      authorization: auth,
      orgId: (req.headers['x-org-id'] as string | undefined) ?? null,
      goOrgId: (req.headers['x-opencode-org-id'] as string | undefined) ?? null,
      userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
    })
    const token = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : null

    if (pathname === '/zen/go/v1/usage') {
      if (token === state.cfToken) return sendJson(res, 403, cfBody)
      if (token === state.expiredToken) {
        return sendJson(res, 401, { error: { type: 'authentication_error', code: 'api_key_expired', message: 'This API key has expired.' } })
      }
      if (token === 'go-key-1') return sendJson(res, 200, state.goUsage.goKey1)
      if (token === 'go-key-2') return sendJson(res, 200, state.goUsage.goKey2)
      if (token === 'go-key-limited') return sendJson(res, 200, state.goUsage.goLimited)
      if (token === state.consoleToken) {
        if (req.headers['x-opencode-org-id'] !== state.consoleOrgId) {
          return sendJson(res, 400, { error: 'missing or wrong x-opencode-org-id' })
        }
        return sendJson(res, 200, state.goUsage.console)
      }
      return sendJson(res, 401, { error: { type: 'authentication_error', code: 'invalid_api_key', message: 'Invalid API key' } })
    }

    if (pathname === '/console/api/policies/current-budgets') {
      if (token === state.cfToken) return sendJson(res, 403, cfBody)
      if (token === state.expiredToken) {
        return sendJson(res, 401, { _tag: 'ApiKeyExpired', code: 'api_key_expired', message: 'This API key has expired.' })
      }
      if (token === state.consoleToken) {
        if (req.headers['x-org-id'] !== state.consoleOrgId) {
          return sendJson(res, 400, { error: 'missing or wrong x-org-id' })
        }
        return sendJson(res, 200, state.budgets)
      }
      // A generic valid API key: service accounts may have no budgets; return 403 Forbidden
      if (token && token.startsWith('console-api-key')) return sendJson(res, 403, { _tag: 'Forbidden' })
      return sendJson(res, 401, { _tag: 'Unauthorized', message: 'Unauthorized' })
    }

    return sendJson(res, 404, { message: 'not found' })
  })
  return Object.assign(handle, { state })
}

export function makeDefaultCredentials(quotaUrl: string, extra: FakeCredential[] = []): FakeCredential[] {
  return [
    { id: 'cred-go-1', integrationID: 'opencode-go', label: 'Go One', active: true, value: { type: 'key', key: 'go-key-1' } },
    { id: 'cred-go-2', integrationID: 'opencode-go', label: 'Go Two', active: false, value: { type: 'key', key: 'go-key-2' } },
    { id: 'cred-go-exp', integrationID: 'opencode-go', label: 'Go Expired', active: false, value: { type: 'key', key: 'expired-key' } },
    {
      id: 'cred-console',
      integrationID: 'opencode',
      label: 'Console OAuth',
      active: false,
      value: {
        type: 'oauth',
        methodID: 'device',
        access: 'console-access-token',
        refresh: 'console-refresh-token',
        expires: Date.now() + 86400000,
        metadata: { server: `${quotaUrl}/console`, orgID: 'wrk_test', orgName: 'Test Workspace' },
      },
    },
    { id: 'cred-api-key', integrationID: 'opencode', label: 'Expired Key', active: true, value: { type: 'key', key: 'expired-key' } },
    { id: 'cred-ds', integrationID: 'deepseek', label: 'DeepSeek', active: true, value: { type: 'key', key: 'sk-FAKE-SECRET-VALUE-12345' } },
    ...extra,
  ]
}

export const FAKE_SECRETS = ['go-key-1', 'go-key-2', 'expired-key', 'console-access-token', 'console-refresh-token', 'sk-FAKE-SECRET-VALUE-12345']

// ---------- temp opencode sqlite db ----------

export interface SeedMessage {
  id: string
  time: number
  data: Record<string, unknown>
}

export interface SeedCredentialRow {
  id: string
  integrationId: string
  label: string
  value: string
  active?: number
}

export function seedOpencodeDb(dbPath: string, seed: { credentials?: SeedCredentialRow[]; messages?: SeedMessage[] }): void {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  const db = new Database(dbPath)
  db.exec(`
    CREATE TABLE IF NOT EXISTS credential (
      id TEXT PRIMARY KEY,
      integration_id TEXT,
      label TEXT NOT NULL,
      value TEXT NOT NULL,
      active INTEGER,
      time_created INTEGER,
      time_updated INTEGER
    );
    CREATE TABLE IF NOT EXISTS message (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL,
      data TEXT NOT NULL
    );
  `)
  const insCred = db.prepare('INSERT OR REPLACE INTO credential (id, integration_id, label, value, active) VALUES (?, ?, ?, ?, ?)')
  for (const c of seed.credentials ?? []) insCred.run(c.id, c.integrationId, c.label, c.value, c.active ?? 1)
  const insMsg = db.prepare('INSERT OR REPLACE INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)')
  for (const m of seed.messages ?? []) insMsg.run(m.id, 'sess', m.time, m.time, JSON.stringify(m.data))
  db.close()
}

export function makeAssistantMessage(opts: {
  providerID: string
  modelID: string
  cost: number
  input?: number
  output?: number
  reasoning?: number
  cacheRead?: number
  cacheWrite?: number
}): Record<string, unknown> {
  return {
    role: 'assistant',
    providerID: opts.providerID,
    modelID: opts.modelID,
    cost: opts.cost,
    tokens: {
      input: opts.input ?? 0,
      output: opts.output ?? 0,
      reasoning: opts.reasoning ?? 0,
      cache: { read: opts.cacheRead ?? 0, write: opts.cacheWrite ?? 0 },
    },
  }
}
