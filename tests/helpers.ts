import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'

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

export function sendJson(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v)
  res.end(JSON.stringify(body))
}

export function sendText(res: http.ServerResponse, status: number, body: string, contentType: string): void {
  res.statusCode = status
  res.setHeader('content-type', contentType)
  res.end(body)
}

// ---------- fake OpenCode Console REST API (opencode.ai) ----------

export interface FakeConsoleAccount {
  token: string
  workspaceId: string
  workspaceName: string
  identity: string
  keyId: string
  keyPrefix: string
  credentialKind: string
  effectiveRole: string
  permissions: string
  scopes: string[]
  expiresAt: string | null
  /** Go allowance response (usage object) or null for 403 (no Go subscription). */
  goUsage: Record<string, unknown> | null
  budgets: Record<string, unknown>[]
  usageCsv: string
  /** Override status for usage export (e.g. 403 missing scope). */
  usageStatus?: number
  /** Override status for /api/v2/me. */
  meStatus?: number
}

export interface FakeConsoleRequest {
  method: string
  path: string
  query: string
  authorization: string | null
  userAgent: string | null
}

export interface FakeConsoleOptions {
  accounts?: FakeConsoleAccount[]
  expiredTokens?: string[]
  cfTokens?: string[]
}

export interface FakeConsoleState {
  accounts: Map<string, FakeConsoleAccount>
  expiredTokens: Set<string>
  cfTokens: Set<string>
  requestLog: FakeConsoleRequest[]
}

export interface FakeConsoleHandle extends HttpServerHandle {
  state: FakeConsoleState
}

export function goUsage(
  rolling: number,
  weekly: number,
  monthly: number,
  status: 'ok' | 'rate-limited' = 'ok',
): Record<string, unknown> {
  return {
    usage: {
      rolling: { status, percent: rolling, resetsAt: '2026-12-29T14:00:00.000Z' },
      weekly: { status: 'ok', percent: weekly, resetsAt: '2027-01-04T00:00:00.000Z' },
      monthly: { status: 'ok', percent: monthly, resetsAt: '2027-01-23T00:00:00.000Z' },
    },
  }
}

export function usageCsv(rows: string[][]): string {
  const header = 'day,user_type,user_id,user_name,provider,model,requests,input_tokens,output_tokens,cache_read_tokens,cache_write_5m_tokens,cache_write_1h_tokens,cost_micro_cents,cost_usd'
  return `\uFEFF${[header, ...rows.map((r) => r.join(','))].join('\r\n')}\r\n`
}

export function defaultFakeAccounts(): FakeConsoleAccount[] {
  return [
    {
      token: 'readonly-key-1',
      workspaceId: 'wrk_one',
      workspaceName: 'Workspace One',
      identity: 'one@example.com',
      keyId: 'sk_one',
      keyPrefix: 'oc_sk_one',
      credentialKind: 'personal_key',
      effectiveRole: 'owner',
      permissions: 'read',
      scopes: ['models:read', 'usage:read', 'budgets:read', 'members:read'],
      expiresAt: null,
      goUsage: goUsage(10, 20, 30),
      budgets: [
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
      usageCsv: usageCsv([
        ['2026-12-29', 'member', 'acc_1', 'one@example.com', 'opencode-go', 'model-a', '10', '1000', '200', '500', '10', '0', '100000000', '0.50'],
        ['2026-12-28', 'member', 'acc_1', 'one@example.com', 'opencode-go', 'model-a', '5', '500', '100', '100', '0', '0', '50000000', '0.25'],
        ['2026-12-28', 'member', 'acc_1', 'one@example.com', 'opencode', 'model-b', '2', '300', '50', '0', '0', '0', '20000000', '0.20'],
      ]),
    },
    {
      token: 'readonly-key-2',
      workspaceId: 'wrk_two',
      workspaceName: 'Workspace Two',
      identity: 'two@example.com',
      keyId: 'sk_two',
      keyPrefix: 'oc_sk_two',
      credentialKind: 'personal_key',
      effectiveRole: 'owner',
      permissions: 'read',
      scopes: ['models:read', 'usage:read', 'budgets:read', 'members:read'],
      expiresAt: null,
      goUsage: goUsage(40, 50, 96),
      budgets: [],
      usageCsv: usageCsv([
        ['2026-12-27', 'member', 'acc_2', 'two@example.com', 'opencode-go', 'model-c', '3', '100', '20', '0', '0', '0', '30000000', '0.30'],
      ]),
    },
    {
      token: 'readonly-key-3',
      workspaceId: 'wrk_one',
      workspaceName: 'Workspace One',
      identity: 'one@example.com',
      keyId: 'sk_three',
      keyPrefix: 'oc_sk_three',
      credentialKind: 'service_key',
      effectiveRole: 'admin',
      permissions: 'read',
      scopes: ['models:read', 'usage:read', 'budgets:read', 'members:read'],
      expiresAt: '2027-06-01T00:00:00.000Z',
      goUsage: goUsage(10, 20, 30),
      budgets: [],
      usageCsv: '', // same workspace as key-1: deduped by workspaceId before calling export
    },
    {
      token: 'limited-key',
      workspaceId: 'wrk_limited',
      workspaceName: 'Limited Workspace',
      identity: 'limited@example.com',
      keyId: 'sk_limited',
      keyPrefix: 'oc_sk_limited',
      credentialKind: 'personal_key',
      effectiveRole: 'owner',
      permissions: 'read',
      scopes: ['models:read', 'usage:read', 'budgets:read', 'members:read'],
      expiresAt: null,
      goUsage: goUsage(100, 20, 30, 'rate-limited'),
      budgets: [],
      usageCsv: usageCsv([]),
    },
    {
      token: 'no-usage-perm-key',
      workspaceId: 'wrk_noperm',
      workspaceName: 'No Usage Workspace',
      identity: 'noperm@example.com',
      keyId: 'sk_noperm',
      keyPrefix: 'oc_sk_noperm',
      credentialKind: 'personal_key',
      effectiveRole: 'member',
      permissions: 'read',
      scopes: ['models:read'],
      expiresAt: null,
      goUsage: null,
      budgets: [],
      usageCsv: '',
      usageStatus: 403,
    },
  ]
}

export async function startFakeConsoleApi(opts: FakeConsoleOptions = {}): Promise<FakeConsoleHandle> {
  const state: FakeConsoleState = {
    accounts: new Map((opts.accounts ?? defaultFakeAccounts()).map((a) => [a.token, a])),
    expiredTokens: new Set(opts.expiredTokens ?? ['expired-key']),
    cfTokens: new Set(opts.cfTokens ?? ['cf-key']),
    requestLog: [],
  }
  const cfBody = {
    title: 'Error 1010: Access denied',
    status: 403,
    error_code: 1010,
    error_name: 'browser_signature_banned',
    cloudflare_error: true,
  }
  const authError = (res: http.ServerResponse) =>
    sendJson(res, 401, { error: { type: 'authentication_error', code: 'invalid_api_key', message: 'Invalid API key' } })

  const handle = await startHttpServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const pathname = url.pathname
    const method = req.method ?? 'GET'
    const auth = req.headers.authorization ?? null
    state.requestLog.push({
      method,
      path: pathname,
      query: url.search,
      authorization: auth,
      userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
    })
    const token = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : null

    if (token && state.cfTokens.has(token)) return sendJson(res, 403, cfBody)
    if (token && state.expiredTokens.has(token)) {
      return sendJson(res, 401, { error: { type: 'authentication_error', code: 'api_key_expired', message: 'This API key has expired.' } })
    }
    const account = token ? state.accounts.get(token) : undefined
    if (!account) return authError(res)

    if (method === 'GET' && pathname === '/console/api/v2/me') {
      if (account.meStatus) return sendJson(res, account.meStatus, { _tag: 'Forbidden' })
      return sendJson(res, 200, {
        workspace: { id: account.workspaceId, name: account.workspaceName },
        credential: {
          kind: account.credentialKind,
          ...(account.credentialKind === 'service_key'
            ? { service_account: { id: `svc_${account.keyId}`, name: account.identity } }
            : { user: { id: `acc_${account.keyId}`, email: account.identity } }),
          key_id: account.keyId,
          key_prefix: account.keyPrefix,
          expires_at: account.expiresAt,
        },
        effective_role: account.effectiveRole,
        permissions: account.permissions,
        scopes: account.scopes,
        links: { index: `${handle.url}/console/api/v2` },
      })
    }

    if (method === 'GET' && pathname === '/zen/go/v1/usage') {
      if (!account.goUsage) return sendJson(res, 403, { error: { type: 'forbidden', message: 'Go not subscribed' } })
      return sendJson(res, 200, account.goUsage)
    }

    if (method === 'GET' && pathname === '/console/api/policies/current-budgets') {
      return sendJson(res, 200, account.budgets)
    }

    if (method === 'GET' && pathname === '/console/api/v2/usage/export') {
      if (account.usageStatus) return sendJson(res, account.usageStatus, { _tag: 'Forbidden' })
      const range = url.searchParams.get('range')
      if (range !== '7d' && range !== '30d' && range !== '90d') return sendText(res, 400, '', 'text/plain')
      const csvBody = account.usageCsv || usageCsv([])
      return sendText(res, 200, csvBody, 'text/csv; charset=utf-8')
    }

    return sendJson(res, 404, { error: 'not_found' })
  })
  return Object.assign(handle, { state })
}

export function writeAccountsConfig(
  dataDir: string,
  accounts: { id: string; name?: string; label?: string; apiKey: string; createdAt?: number }[],
): string {
  fs.mkdirSync(dataDir, { recursive: true })
  const file = path.join(dataDir, 'accounts.json')
  const entries = accounts.map((a) => ({
    id: a.id,
    name: a.name ?? a.label ?? '',
    apiKey: a.apiKey,
    createdAt: a.createdAt ?? 1000,
  }))
  fs.writeFileSync(file, JSON.stringify({ version: 1, accounts: entries }, null, 2), 'utf8')
  return file
}

export const FAKE_SECRETS = ['readonly-key-1', 'readonly-key-2', 'readonly-key-3', 'limited-key', 'expired-key', 'cf-key', 'no-usage-perm-key']
