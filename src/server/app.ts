import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import fs from 'node:fs'
import path from 'node:path'
import type { AlertRuleInput } from '../core/types'
import type { WorkbenchCore } from './workbench'
import { AccountServiceError } from '../accounts/service'
import { AuthError, SESSION_COOKIE } from '../auth/service'
import { normalizeUsageRange } from '../console/usage'
import { NotificationChannelError } from '../notifications/types'
import { HEALTH_VERSION, alertEventsResponse, accountsResponse, healthResponse, quotasResponse } from './views'

const PUBLIC_API_PATHS = new Set([
  '/api/health',
  '/api/auth/status',
  '/api/auth/setup',
  '/api/auth/login',
  '/api/auth/logout',
])

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
}

function normalizeHost(host: string): string {
  const lower = host.trim().toLowerCase()
  if (lower.endsWith(':80')) return lower.slice(0, -3)
  if (lower.endsWith(':443')) return lower.slice(0, -4)
  return lower
}

/**
 * Remote access is enabled by default, so the Host header is no longer restricted
 * to loopback names. When a browser sends an Origin header, it must still be
 * same-host with the request (Host header or request URL) to block cross-site requests.
 */
function originMatchesHost(origin: string, hostHeader: string | undefined, requestUrl: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(origin)
  } catch {
    return false
  }
  let expectedHost: string
  if (hostHeader && hostHeader.trim()) {
    expectedHost = normalizeHost(hostHeader)
  } else {
    try {
      expectedHost = normalizeHost(new URL(requestUrl).host)
    } catch {
      return false
    }
  }
  return normalizeHost(parsed.host) === expectedHost
}

function clientIp(c: any): string {
  try {
    const address = c.env?.incoming?.socket?.remoteAddress
    if (typeof address === 'string' && address) return address
  } catch {
    // ignore
  }
  const forwarded = c.req.header('x-forwarded-for')
  if (typeof forwarded === 'string' && forwarded.trim()) return forwarded.split(',')[0].trim()
  const realIp = c.req.header('x-real-ip')
  if (typeof realIp === 'string' && realIp.trim()) return realIp.trim()
  return 'local'
}

function requestIsHttps(c: any): boolean {
  const proto = c.req.header('x-forwarded-proto')
  if (typeof proto === 'string' && proto.split(',')[0].trim().toLowerCase() === 'https') return true
  try {
    return new URL(c.req.url).protocol === 'https:'
  } catch {
    return false
  }
}

function setSessionCookie(c: any, token: string, maxAgeSeconds: number): void {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: maxAgeSeconds,
    secure: requestIsHttps(c),
  })
}

function authError(c: any, error: unknown): Response {
  if (error instanceof AuthError) return c.json({ error: error.message }, error.status as any)
  return c.json({ error: errorMessage(error) }, 500)
}

function confirmed(c: { req: { header: (name: string) => string | undefined } }): boolean {
  const value = c.req.header('x-ocw-confirm')
  return typeof value === 'string' && value.toLowerCase() === 'true'
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function accountError(c: any, error: unknown): Response {
  if (error instanceof AccountServiceError) return c.json({ error: error.message }, error.status as any)
  return c.json({ error: errorMessage(error) }, 500)
}

function notificationError(c: any, error: unknown): Response {
  if (error instanceof NotificationChannelError) return c.json({ error: error.message }, error.status as any)
  return c.json({ error: errorMessage(error) }, 500)
}

function serveStatic(c: any, webDistDir: string): Response {
  const url = new URL(c.req.url)
  let rel: string
  try {
    rel = decodeURIComponent(url.pathname)
  } catch {
    return c.json({ error: 'bad_request' }, 400)
  }
  const distRoot = path.resolve(webDistDir)
  const tryFile = (relative: string): { file: string; body: Buffer } | null => {
    const clean = relative.replace(/^\/+/, '')
    const resolved = path.resolve(distRoot, clean === '' ? 'index.html' : clean)
    if (resolved !== distRoot && !resolved.startsWith(distRoot + path.sep)) return null
    try {
      const stat = fs.statSync(resolved)
      if (!stat.isFile()) return null
      return { file: resolved, body: fs.readFileSync(resolved) }
    } catch {
      return null
    }
  }
  let found = tryFile(rel)
  if (!found && !path.extname(rel)) found = tryFile('index.html')
  if (!found) {
    return c.text('Web UI not built or file not found. Run `npm run build` to build the web UI.', 404)
  }
  const ext = path.extname(found.file).toLowerCase()
  return new Response(new Uint8Array(found.body), {
    status: 200,
    headers: { 'content-type': MIME[ext] ?? 'application/octet-stream', 'cache-control': 'no-store' },
  })
}

export function createApp(core: WorkbenchCore): Hono {
  const app = new Hono()

  app.use('*', async (c, next) => {
    const origin = c.req.header('origin')
    if (origin !== undefined && !originMatchesHost(origin, c.req.header('host'), c.req.url)) {
      return c.json({ error: 'forbidden origin' }, 403)
    }
    await next()
  })

  app.use('/api/*', async (c, next) => {
    const pathname = new URL(c.req.url).pathname
    if (PUBLIC_API_PATHS.has(pathname)) return next()
    const token = getCookie(c, SESSION_COOKIE)
    if (!core.auth.hasValidSession(token)) {
      return c.json({ error: '未登录或登录已过期' }, 401)
    }
    await next()
  })

  const deps = () => ({ repo: core.repo, registry: core.registry, poller: core.poller, notifications: core.notifications })

  app.get('/api/auth/status', (c) => {
    const token = getCookie(c, SESSION_COOKIE)
    return c.json(core.auth.status(token))
  })

  app.post('/api/auth/setup', async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: '请求体必须是 JSON' }, 400)
    }
    try {
      const input = (body ?? {}) as { username?: unknown; password?: unknown }
      const result = core.auth.setup(input)
      setSessionCookie(c, result.token, result.maxAgeSeconds)
      return c.json({ ok: true, user: result.user })
    } catch (error) {
      return authError(c, error)
    }
  })

  app.post('/api/auth/login', async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: '请求体必须是 JSON' }, 400)
    }
    try {
      const input = (body ?? {}) as { username?: unknown; password?: unknown; remember?: unknown }
      const result = core.auth.login(input, clientIp(c))
      setSessionCookie(c, result.token, result.maxAgeSeconds)
      return c.json({ ok: true, user: result.user })
    } catch (error) {
      return authError(c, error)
    }
  })

  app.post('/api/auth/logout', (c) => {
    deleteCookie(c, SESSION_COOKIE, { path: '/' })
    return c.json({ ok: true })
  })

  app.post('/api/auth/account', async (c) => {
    if (!confirmed(c)) return c.json({ error: 'confirmation_required: 缺少 X-OCW-Confirm: true' }, 400)
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: '请求体必须是 JSON' }, 400)
    }
    const token = getCookie(c, SESSION_COOKIE)
    try {
      const input = (body ?? {}) as { currentPassword?: unknown; username?: unknown; newPassword?: unknown }
      const result = core.auth.changeAccount(token, input)
      setSessionCookie(c, result.token, result.maxAgeSeconds)
      return c.json({ ok: true, user: result.user })
    } catch (error) {
      return authError(c, error)
    }
  })

  app.get('/api/health', async (c) => {
    const token = getCookie(c, SESSION_COOKIE)
    if (!core.auth.hasValidSession(token)) {
      return c.json({ ok: true, version: HEALTH_VERSION, now: Date.now() })
    }
    return c.json(await healthResponse(deps()))
  })

  app.get('/api/accounts', async (c) => {
    try {
      await core.accounts.syncAll()
    } catch (error) {
      return accountError(c, error)
    }
    return c.json(accountsResponse(core.repo))
  })

  app.post('/api/accounts/sync', async (c) => {
    try {
      await core.accounts.syncAll()
      core.events.emit('account.changed', { action: 'synced' })
    } catch (error) {
      return accountError(c, error)
    }
    return c.json(accountsResponse(core.repo))
  })

  app.post('/api/accounts', async (c) => {
    if (!confirmed(c)) return c.json({ error: 'confirmation_required: 缺少 X-OCW-Confirm: true' }, 400)
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: '请求体必须是 JSON' }, 400)
    }
    try {
      const { account } = await core.accounts.addAccount(body as { name?: unknown; label?: unknown; apiKey?: unknown })
      const items = accountsResponse(core.repo).items
      const item = items.find((i) => i.credentialId === account.credentialId)
      core.events.emit('account.changed', { action: 'added', credentialId: account.credentialId })
      void core.poller.refreshNow().catch(() => undefined)
      return c.json({ ok: true, item })
    } catch (error) {
      return accountError(c, error)
    }
  })

  app.patch('/api/accounts/:id', async (c) => {
    if (!confirmed(c)) return c.json({ error: 'confirmation_required: 缺少 X-OCW-Confirm: true' }, 400)
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: '请求体必须是 JSON' }, 400)
    }
    const id = c.req.param('id')
    const b = body as { name?: unknown; label?: unknown }
    try {
      const { account } = await core.accounts.renameAccount(id, b?.name ?? b?.label)
      const item = accountsResponse(core.repo).items.find((i) => i.credentialId === account.credentialId)
      core.events.emit('account.changed', { action: 'renamed', credentialId: account.credentialId })
      return c.json({ ok: true, item })
    } catch (error) {
      return accountError(c, error)
    }
  })

  app.delete('/api/accounts/:id', async (c) => {
    if (!confirmed(c)) return c.json({ error: 'confirmation_required: 缺少 X-OCW-Confirm: true' }, 400)
    const id = c.req.param('id')
    try {
      await core.accounts.removeAccount(id)
    } catch (error) {
      return accountError(c, error)
    }
    core.events.emit('account.changed', { action: 'deleted', credentialId: id })
    return c.json({ ok: true })
  })

  app.post('/api/accounts/:id/activate', (c) => {
    return c.json({ error: 'Console API key 账号模式不支持切换激活账号' }, 400)
  })

  app.get('/api/quotas', (c) => c.json(quotasResponse(deps())))

  app.post('/api/quotas/refresh', async (c) => {
    try {
      await core.poller.refreshNow()
    } catch (error) {
      return c.json({ error: `刷新失败：${errorMessage(error)}` }, 500)
    }
    return c.json(quotasResponse(deps()))
  })

  app.get('/api/usage', async (c) => {
    const raw = c.req.query('range') ?? '7d'
    const range = normalizeUsageRange(raw)
    if (!range) return c.json({ error: 'range 必须是 7d、30d 或 90d' }, 400)
    try {
      return c.json(await core.aggregateUsage(range))
    } catch (error) {
      return c.json({ error: `用量查询失败：${errorMessage(error)}` }, 500)
    }
  })

  app.get('/api/alerts/rules', (c) => c.json({ items: core.repo.listAlertRules() }))

  app.put('/api/alerts/rules', async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: '请求体必须是 JSON' }, 400)
    }
    const rules = (body as { rules?: unknown })?.rules
    if (!Array.isArray(rules)) return c.json({ error: '请求体必须包含 rules 数组' }, 400)
    const inputs: AlertRuleInput[] = []
    for (const [index, raw] of rules.entries()) {
      if (!raw || typeof raw !== 'object') return c.json({ error: `rules[${index}] 必须是对象` }, 400)
      const r = raw as Record<string, unknown>
      const meterKey = r.meterKey
      const threshold = r.threshold
      const severity = r.severity
      if (typeof meterKey !== 'string' || !meterKey.trim()) return c.json({ error: `rules[${index}].meterKey 必须是非空字符串` }, 400)
      if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
        return c.json({ error: `rules[${index}].threshold 必须在 0–100 之间` }, 400)
      }
      if (severity !== 'warning' && severity !== 'critical') {
        return c.json({ error: `rules[${index}].severity 必须是 warning 或 critical` }, 400)
      }
      if (r.credentialId !== undefined && r.credentialId !== null && typeof r.credentialId !== 'string') {
        return c.json({ error: `rules[${index}].credentialId 必须是字符串或 null` }, 400)
      }
      if (r.enabled !== undefined && typeof r.enabled !== 'boolean') {
        return c.json({ error: `rules[${index}].enabled 必须是布尔值` }, 400)
      }
      inputs.push({
        ...(typeof r.id === 'number' ? { id: r.id } : {}),
        credentialId: (r.credentialId as string | null | undefined) ?? null,
        meterKey: meterKey.trim(),
        threshold,
        severity,
        enabled: r.enabled !== false,
      })
    }
    const saved = core.repo.replaceAlertRules(inputs)
    return c.json({ items: saved })
  })

  app.get('/api/alerts/events', (c) => {
    const raw = Number(c.req.query('limit') ?? 50)
    const limit = Number.isFinite(raw) ? Math.min(500, Math.max(1, Math.trunc(raw))) : 50
    return c.json(alertEventsResponse(core.repo, limit))
  })

  app.get('/api/notification-channels', (c) => c.json({ items: core.notifications.listChannels() }))

  app.post('/api/notification-channels', async (c) => {
    if (!confirmed(c)) return c.json({ error: 'confirmation_required: 缺少 X-OCW-Confirm: true' }, 400)
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: '请求体必须是 JSON' }, 400)
    }
    try {
      const item = core.notifications.createChannel(body)
      return c.json({ ok: true, item })
    } catch (error) {
      return notificationError(c, error)
    }
  })

  app.patch('/api/notification-channels/:id', async (c) => {
    if (!confirmed(c)) return c.json({ error: 'confirmation_required: 缺少 X-OCW-Confirm: true' }, 400)
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: '请求体必须是 JSON' }, 400)
    }
    try {
      const item = core.notifications.updateChannel(c.req.param('id'), body)
      return c.json({ ok: true, item })
    } catch (error) {
      return notificationError(c, error)
    }
  })

  app.delete('/api/notification-channels/:id', (c) => {
    if (!confirmed(c)) return c.json({ error: 'confirmation_required: 缺少 X-OCW-Confirm: true' }, 400)
    try {
      core.notifications.deleteChannel(c.req.param('id'))
      return c.json({ ok: true })
    } catch (error) {
      return notificationError(c, error)
    }
  })

  app.post('/api/notification-channels/:id/test', async (c) => {
    if (!confirmed(c)) return c.json({ error: 'confirmation_required: 缺少 X-OCW-Confirm: true' }, 400)
    try {
      return c.json(await core.notifications.testChannel(c.req.param('id')))
    } catch (error) {
      return notificationError(c, error)
    }
  })

  app.get('/api/notification-deliveries', (c) => {
    const raw = Number(c.req.query('limit') ?? 50)
    const limit = Number.isFinite(raw) ? Math.min(500, Math.max(1, Math.trunc(raw))) : 50
    const channelId = c.req.query('channelId') || undefined
    return c.json({ items: core.repo.listNotificationDeliveries(limit, channelId) })
  })

  app.get('/api/settings', (c) => c.json(core.repo.getSettings()))

  app.put('/api/settings', async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: '请求体必须是 JSON' }, 400)
    }
    const b = body as Record<string, unknown>
    const patch: { pollIntervalMs?: number; notifyEnabled?: boolean; debugRawSnapshots?: boolean } = {}
    if (b.pollIntervalMs !== undefined) {
      if (typeof b.pollIntervalMs !== 'number' || !Number.isFinite(b.pollIntervalMs) || b.pollIntervalMs < 5000 || b.pollIntervalMs > 600000) {
        return c.json({ error: 'pollIntervalMs 必须在 5000–600000 之间' }, 400)
      }
      patch.pollIntervalMs = Math.trunc(b.pollIntervalMs)
    }
    if (b.notifyEnabled !== undefined) {
      if (typeof b.notifyEnabled !== 'boolean') return c.json({ error: 'notifyEnabled 必须是布尔值' }, 400)
      patch.notifyEnabled = b.notifyEnabled
    }
    if (b.debugRawSnapshots !== undefined) {
      if (typeof b.debugRawSnapshots !== 'boolean') return c.json({ error: 'debugRawSnapshots 必须是布尔值' }, 400)
      patch.debugRawSnapshots = b.debugRawSnapshots
    }
    const saved = core.repo.setSettings(patch)
    if (patch.pollIntervalMs !== undefined) core.poller.notifySettingsChanged()
    return c.json(saved)
  })

  app.get('/api/events', (c) => {
    return streamSSE(c, async (stream) => {
      let closed = false
      const unsubscribe = core.events.subscribe((event) => {
        if (closed) return
        void stream.writeSSE({ event: event.type, data: JSON.stringify(event.data) }).catch(() => undefined)
      })
      const ping = setInterval(() => {
        if (closed) return
        void stream.writeSSE({ event: 'ping', data: '{}' }).catch(() => undefined)
      }, 15000)
      ping.unref?.()
      await stream.writeSSE({ event: 'hello', data: JSON.stringify({ now: Date.now() }) }).catch(() => undefined)
      await new Promise<void>((resolve) => {
        stream.onAbort(() => {
          closed = true
          clearInterval(ping)
          unsubscribe()
          resolve()
        })
      })
    })
  })

  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404))

  app.get('*', (c) => serveStatic(c, core.config.webDistDir))

  app.onError((error, c) => {
    const message = errorMessage(error)
    return c.json({ error: message }, 500)
  })

  return app
}
