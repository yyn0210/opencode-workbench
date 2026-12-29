import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { defaultConfig } from '../src/core/config'
import { AuthStore } from '../src/auth/store'
import { AuthError, AuthService, DEFAULT_SESSION_TTL_MS, REMEMBER_SESSION_TTL_MS } from '../src/auth/service'
import { createWorkbench, type Workbench } from '../src/server/workbench'
import { login as webLogin, updateAccount as webUpdateAccount } from '../src/web/api'
import { startFakeConsoleApi, tempDir } from './helpers'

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
  let json: any = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: res.status, json, text, headers: res.headers }
}

function sessionCookie(res: { headers: Headers }): string {
  const setCookie = res.headers.get('set-cookie') ?? ''
  const first = setCookie.split(';')[0]
  if (!first.startsWith('ocw_session=')) throw new Error(`missing session cookie: ${setCookie}`)
  return first
}

async function setup() {
  const dir = tempDir()
  const dataDir = path.join(dir, 'data')
  const fake = await startFakeConsoleApi()
  const config = defaultConfig({
    dataDir,
    consoleBaseUrl: `${fake.url}/console`,
    goBaseUrl: fake.url,
    pollIntervalMs: 45000,
    requestTimeoutMs: 5000,
    webDistDir: path.resolve('dist/web'),
  })
  const wb = createWorkbench({ config })
  return {
    wb,
    fake,
    dataDir,
    dir,
    config,
    close: async () => {
      await wb.close()
      await fake.close()
    },
  }
}

const ADMIN = { username: 'admin', password: 'secret-password-123' }
const CONFIRM = { 'x-ocw-confirm': 'true' }

describe('authentication', () => {
  it('stores credentials in auth.json with a scrypt hash and keeps secrets out of workbench.db and responses', async () => {
    const ctx = await setup()
    try {
      const setupRes = await call(ctx.wb, 'POST', '/api/auth/setup', { body: ADMIN })
      expect(setupRes.status).toBe(200)
      expect(setupRes.json).toEqual({ ok: true, user: { username: 'admin' } })
      const cookie = sessionCookie(setupRes)
      expect((await call(ctx.wb, 'GET', '/api/auth/status', { headers: { cookie } })).json).toEqual({
        requiresSetup: false,
        authenticated: true,
        username: 'admin',
      })

      const authPath = path.join(ctx.dataDir, 'auth.json')
      const fileText = fs.readFileSync(authPath, 'utf8')
      const record = JSON.parse(fileText)
      expect(record).toMatchObject({ version: 1, username: 'admin', passwordVersion: 1 })
      expect(record.passwordHash).toMatch(/^scrypt\$16384\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/)
      expect(record.sessionSecret).toMatch(/^[0-9a-f]{64}$/)
      expect(typeof record.createdAt).toBe('number')
      expect(typeof record.passwordChangedAt).toBe('number')
      expect(fileText).not.toContain(ADMIN.password)
      expect(fileText).not.toContain(cookie.split('=')[1])
      if (process.platform !== 'win32') expect(fs.statSync(authPath).mode & 0o777).toBe(0o600)

      for (const text of [setupRes.text, (await call(ctx.wb, 'GET', '/api/auth/status', { headers: { cookie } })).text]) {
        expect(text).not.toContain(ADMIN.password)
        expect(text).not.toContain(record.passwordHash)
        expect(text).not.toContain(record.sessionSecret)
      }

      // Same password in another data dir gets a different salt/hash.
      const ctx2 = await setup()
      try {
        expect((await call(ctx2.wb, 'POST', '/api/auth/setup', { body: ADMIN })).status).toBe(200)
        const record2 = JSON.parse(fs.readFileSync(path.join(ctx2.dataDir, 'auth.json'), 'utf8'))
        expect(record2.passwordHash).not.toBe(record.passwordHash)
        expect(record2.sessionSecret).not.toBe(record.sessionSecret)
      } finally {
        await ctx2.close()
      }

      await call(ctx.wb, 'POST', '/api/quotas/refresh', { headers: { cookie } })
      ctx.wb.db.pragma('wal_checkpoint(FULL)')
      const dbBytes = fs.readFileSync(path.join(ctx.dataDir, 'workbench.db'))
      expect(dbBytes.includes(Buffer.from(ADMIN.password))).toBe(false)
      expect(dbBytes.includes(Buffer.from(record.passwordHash))).toBe(false)
      expect(dbBytes.includes(Buffer.from(record.sessionSecret))).toBe(false)

      const viaStatic = await call(ctx.wb, 'GET', '/auth.json', { headers: { cookie } })
      expect(viaStatic.text).not.toContain(record.passwordHash)
      expect(viaStatic.text).not.toContain('sessionSecret')

      // credentials survive a restart
      await ctx.wb.close()
      const wb2 = createWorkbench({ config: ctx.config })
      try {
        expect((await call(wb2, 'GET', '/api/auth/status')).json).toEqual({ requiresSetup: false, authenticated: false })
        const login = await call(wb2, 'POST', '/api/auth/login', { body: ADMIN })
        expect(login.status).toBe(200)
        expect(login.json).toEqual({ ok: true, user: { username: 'admin' } })
      } finally {
        await wb2.close()
      }
    } finally {
      await ctx.close()
    }
  })

  it('validates first-run setup input and refuses re-initialization', async () => {
    const ctx = await setup()
    try {
      expect((await call(ctx.wb, 'GET', '/api/auth/status')).json).toEqual({ requiresSetup: true, authenticated: false })
      const invalidBodies = [
        {},
        { username: '   ', password: 'long-enough-password' },
        { username: 'a'.repeat(65), password: 'long-enough-password' },
        { username: 'bad\u0001name', password: 'long-enough-password' },
        { username: 'admin', password: 'short' },
        { username: 'admin', password: 'p'.repeat(201) },
      ]
      for (const body of invalidBodies) {
        const res = await call(ctx.wb, 'POST', '/api/auth/setup', { body })
        expect(res.status).toBe(400)
        expect(typeof res.json.error).toBe('string')
      }
      const badJson = await call(ctx.wb, 'POST', '/api/auth/setup')
      expect(badJson.status).toBe(400)
      expect((await call(ctx.wb, 'POST', '/api/auth/setup', { body: null })).status).toBe(400)
      expect(fs.existsSync(path.join(ctx.dataDir, 'auth.json'))).toBe(false)

      const created = await call(ctx.wb, 'POST', '/api/auth/setup', { body: { username: '  admin  ', password: ADMIN.password } })
      expect(created.status).toBe(200)
      expect(created.json).toEqual({ ok: true, user: { username: 'admin' } })
      const setCookie = created.headers.get('set-cookie') ?? ''
      expect(setCookie).toContain('ocw_session=')
      expect(setCookie).toContain('Max-Age=604800')
      expect(setCookie).toContain('HttpOnly')
      expect(setCookie).toContain('SameSite=Lax')
      expect(setCookie).toContain('Path=/')
      const cookie = sessionCookie(created)
      expect((await call(ctx.wb, 'GET', '/api/auth/status', { headers: { cookie } })).json).toEqual({
        requiresSetup: false,
        authenticated: true,
        username: 'admin',
      })

      const hashBefore = JSON.parse(fs.readFileSync(path.join(ctx.dataDir, 'auth.json'), 'utf8')).passwordHash
      const again = await call(ctx.wb, 'POST', '/api/auth/setup', { body: { username: 'hacker', password: 'another-secret-123' } })
      expect(again.status).toBe(409)
      const record = JSON.parse(fs.readFileSync(path.join(ctx.dataDir, 'auth.json'), 'utf8'))
      expect(record.username).toBe('admin')
      expect(record.passwordHash).toBe(hashBefore)
    } finally {
      await ctx.close()
    }
  })

  it('logs in with signed session cookies, rate limits failures, logs out and survives restart', async () => {
    const ctx = await setup()
    try {
      await call(ctx.wb, 'POST', '/api/auth/setup', { body: ADMIN })

      const wrongPass = await call(ctx.wb, 'POST', '/api/auth/login', {
        body: { username: 'admin', password: 'wrong-password' },
        headers: { 'x-forwarded-for': '10.0.0.1' },
      })
      const wrongUser = await call(ctx.wb, 'POST', '/api/auth/login', {
        body: { username: 'nobody', password: 'wrong-password' },
        headers: { 'x-forwarded-for': '10.0.0.2' },
      })
      expect(wrongPass.status).toBe(401)
      expect(wrongUser.status).toBe(401)
      expect(wrongPass.json.error).toBe(wrongUser.json.error)
      expect(wrongPass.headers.get('set-cookie')).toBeNull()

      const login = await call(ctx.wb, 'POST', '/api/auth/login', { body: ADMIN, headers: { 'x-forwarded-for': '10.0.0.3' } })
      expect(login.status).toBe(200)
      expect(login.json).toEqual({ ok: true, user: { username: 'admin' } })
      expect(login.text).not.toContain('passwordHash')
      const setCookie = login.headers.get('set-cookie') ?? ''
      expect(setCookie).toContain('Max-Age=604800')
      expect(setCookie.toLowerCase()).not.toContain('secure')
      const cookie = sessionCookie(login)
      expect((await call(ctx.wb, 'GET', '/api/accounts', { headers: { cookie } })).status).toBe(200)
      expect((await call(ctx.wb, 'GET', '/api/auth/status', { headers: { cookie } })).json).toEqual({
        requiresSetup: false,
        authenticated: true,
        username: 'admin',
      })

      const remembered = await call(ctx.wb, 'POST', '/api/auth/login', { body: { ...ADMIN, remember: true } })
      expect(remembered.headers.get('set-cookie')).toContain('Max-Age=2592000')
      const secureLogin = await call(ctx.wb, 'POST', '/api/auth/login', { body: ADMIN, headers: { 'x-forwarded-proto': 'https' } })
      expect(secureLogin.headers.get('set-cookie')).toMatch(/Secure/i)

      const tampered = `${cookie.slice(0, -2)}${cookie.endsWith('aa') ? 'bb' : 'aa'}`
      expect((await call(ctx.wb, 'GET', '/api/accounts', { headers: { cookie: tampered } })).status).toBe(401)

      const logout = await call(ctx.wb, 'POST', '/api/auth/logout', { headers: { cookie } })
      expect(logout.status).toBe(200)
      expect(logout.json).toEqual({ ok: true })
      expect((logout.headers.get('set-cookie') ?? '').toLowerCase()).toContain('max-age=0')

      for (let i = 0; i < 5; i += 1) {
        const fail = await call(ctx.wb, 'POST', '/api/auth/login', {
          body: { username: 'admin', password: 'wrong-password' },
          headers: { 'x-forwarded-for': '10.9.9.9' },
        })
        expect(fail.status).toBe(401)
      }
      const locked = await call(ctx.wb, 'POST', '/api/auth/login', {
        body: ADMIN,
        headers: { 'x-forwarded-for': '10.9.9.9' },
      })
      expect(locked.status).toBe(429)
      const otherIp = await call(ctx.wb, 'POST', '/api/auth/login', {
        body: ADMIN,
        headers: { 'x-forwarded-for': '10.9.9.10' },
      })
      expect(otherIp.status).toBe(200)

      await ctx.wb.close()
      const wb2 = createWorkbench({ config: ctx.config })
      try {
        expect((await call(wb2, 'GET', '/api/accounts', { headers: { cookie } })).status).toBe(200)
      } finally {
        await wb2.close()
      }
    } finally {
      await ctx.close()
    }
  })

  it('expires session tokens and enforces login failure lockout with a controllable clock', () => {
    const dir = tempDir()
    const store = new AuthStore(path.join(dir, 'auth.json'))
    let now = 1_700_000_000_000
    const svc = new AuthService({ store, now: () => now })
    const { token } = svc.setup(ADMIN)
    expect(svc.hasValidSession(token)?.username).toBe('admin')
    now += DEFAULT_SESSION_TTL_MS + 1
    expect(svc.hasValidSession(token)).toBeNull()

    const remembered = svc.login({ ...ADMIN, remember: true }, '1.1.1.1')
    expect(remembered.maxAgeSeconds).toBe(REMEMBER_SESSION_TTL_MS / 1000)
    now += REMEMBER_SESSION_TTL_MS - 1000
    expect(svc.hasValidSession(remembered.token)?.username).toBe('admin')
    now += 2000
    expect(svc.hasValidSession(remembered.token)).toBeNull()

    // 5 failures lock the IP+username pair for 60 seconds; other IPs are unaffected.
    const failing = () => {
      try {
        svc.login({ username: 'admin', password: 'wrong-password' }, '2.2.2.2')
        throw new Error('expected login to fail')
      } catch (error) {
        expect(error).toBeInstanceOf(AuthError)
        expect((error as AuthError).status).toBe(401)
      }
    }
    for (let i = 0; i < 5; i += 1) failing()
    let lockedStatus = 0
    try {
      svc.login(ADMIN, '2.2.2.2')
    } catch (error) {
      lockedStatus = error instanceof AuthError ? error.status : 0
    }
    expect(lockedStatus).toBe(429)
    expect(svc.login(ADMIN, '3.3.3.3').user.username).toBe('admin')
    now += 60_001
    expect(svc.login(ADMIN, '2.2.2.2').user.username).toBe('admin')
  })

  it('requires login for protected APIs and keeps public endpoints minimal', async () => {
    const ctx = await setup()
    try {
      const protectedRequests: [string, string][] = [
        ['GET', '/api/accounts'],
        ['GET', '/api/quotas'],
        ['GET', '/api/usage?range=7d'],
        ['POST', '/api/quotas/refresh'],
        ['GET', '/api/settings'],
        ['PUT', '/api/settings'],
        ['GET', '/api/alerts/rules'],
        ['GET', '/api/alerts/events'],
        ['GET', '/api/notification-channels'],
        ['GET', '/api/notification-deliveries'],
        ['GET', '/api/events'],
        ['GET', '/api/auth/account'],
        ['POST', '/api/auth/account'],
      ]
      for (const [method, urlPath] of protectedRequests) {
        const res = await call(ctx.wb, method, urlPath, method === 'PUT' || method === 'POST' ? { body: {} } : {})
        expect(res.status, `${method} ${urlPath}`).toBe(401)
        expect(res.json?.error).toBeTruthy()
      }
      const health = await call(ctx.wb, 'GET', '/api/health')
      expect(health.status).toBe(200)
      expect(Object.keys(health.json).sort()).toEqual(['now', 'ok', 'version'])
      expect(health.json).toMatchObject({ ok: true, version: '0.1.0', now: expect.any(Number) })
      expect((await call(ctx.wb, 'GET', '/api/auth/status')).status).toBe(200)

      const setupRes = await call(ctx.wb, 'POST', '/api/auth/setup', { body: ADMIN })
      const cookie = sessionCookie(setupRes)
      const healthAuthed = await call(ctx.wb, 'GET', '/api/health', { headers: { cookie } })
      expect(healthAuthed.json).toMatchObject({
        ok: true,
        version: '0.1.0',
        mode: 'console-api-key',
        accounts: { total: 0, withWorkspace: 0 },
        channels: { total: 0, enabled: 0, selected: 0 },
      })
      expect((await call(ctx.wb, 'GET', '/api/accounts', { headers: { cookie } })).status).toBe(200)
      expect((await call(ctx.wb, 'GET', '/api/quotas', { headers: { cookie } })).status).toBe(200)
      expect((await call(ctx.wb, 'GET', '/api/settings', { headers: { cookie } })).status).toBe(200)
      expect((await call(ctx.wb, 'GET', '/api/usage?range=7d', { headers: { cookie } })).status).toBe(200)
      expect((await call(ctx.wb, 'GET', '/api/alerts/rules', { headers: { cookie } })).status).toBe(200)
      expect((await call(ctx.wb, 'GET', '/api/notification-channels', { headers: { cookie } })).status).toBe(200)
      expect((await call(ctx.wb, 'GET', '/api/notification-deliveries', { headers: { cookie } })).status).toBe(200)

      // write APIs still require X-OCW-Confirm
      const noConfirm = await call(ctx.wb, 'POST', '/api/accounts', { headers: { cookie }, body: {} })
      expect(noConfirm.status).toBe(400)
      expect(noConfirm.json.error).toContain('confirmation_required')
      const noConfirmChannel = await call(ctx.wb, 'POST', '/api/notification-channels', { headers: { cookie }, body: {} })
      expect(noConfirmChannel.status).toBe(400)
      expect(noConfirmChannel.json.error).toContain('confirmation_required')

      expect((await call(ctx.wb, 'GET', '/api/unknown', { headers: { cookie } })).status).toBe(404)
    } finally {
      await ctx.close()
    }
  })

  it('changes username and password after login and invalidates old sessions on password change', async () => {
    const ctx = await setup()
    try {
      const setupRes = await call(ctx.wb, 'POST', '/api/auth/setup', { body: ADMIN })
      const cookie = sessionCookie(setupRes)
      const authPath = path.join(ctx.dataDir, 'auth.json')
      const before = JSON.parse(fs.readFileSync(authPath, 'utf8'))

      expect(
        (
          await call(ctx.wb, 'POST', '/api/auth/account', {
            body: { currentPassword: ADMIN.password, username: 'other' },
            headers: CONFIRM,
          })
        ).status,
      ).toBe(401)
      expect(
        (
          await call(ctx.wb, 'POST', '/api/auth/account', {
            body: { currentPassword: ADMIN.password, username: 'other' },
            headers: { cookie },
          })
        ).status,
      ).toBe(400)
      const wrong = await call(ctx.wb, 'POST', '/api/auth/account', {
        body: { currentPassword: 'nope-nope-nope', username: 'other' },
        headers: { cookie, ...CONFIRM },
      })
      expect(wrong.status).toBe(400)
      expect(JSON.parse(fs.readFileSync(authPath, 'utf8'))).toEqual(before)
      expect((await call(ctx.wb, 'POST', '/api/auth/account', { body: { currentPassword: ADMIN.password }, headers: { cookie, ...CONFIRM } })).status).toBe(400)
      expect(
        (await call(ctx.wb, 'POST', '/api/auth/account', { body: { currentPassword: ADMIN.password, newPassword: 'short' }, headers: { cookie, ...CONFIRM } }))
          .status,
      ).toBe(400)
      expect((await call(ctx.wb, 'POST', '/api/auth/account', { body: { currentPassword: ADMIN.password, username: '' }, headers: { cookie, ...CONFIRM } })).status).toBe(
        400,
      )

      const renamed = await call(ctx.wb, 'POST', '/api/auth/account', {
        body: { currentPassword: ADMIN.password, username: 'root-admin' },
        headers: { cookie, ...CONFIRM },
      })
      expect(renamed.status).toBe(200)
      expect(renamed.json).toEqual({ ok: true, user: { username: 'root-admin' } })
      expect((await call(ctx.wb, 'GET', '/api/accounts', { headers: { cookie } })).status).toBe(200)
      expect((await call(ctx.wb, 'GET', '/api/auth/status', { headers: { cookie } })).json.username).toBe('root-admin')
      expect((await call(ctx.wb, 'POST', '/api/auth/login', { body: { username: 'admin', password: ADMIN.password } })).status).toBe(401)
      const loginNew = await call(ctx.wb, 'POST', '/api/auth/login', { body: { username: 'root-admin', password: ADMIN.password } })
      expect(loginNew.status).toBe(200)
      const secondCookie = sessionCookie(loginNew)

      const mid = JSON.parse(fs.readFileSync(authPath, 'utf8'))
      const changed = await call(ctx.wb, 'POST', '/api/auth/account', {
        body: { currentPassword: ADMIN.password, newPassword: 'new-secret-456' },
        headers: { cookie: secondCookie, ...CONFIRM },
      })
      expect(changed.status).toBe(200)
      const freshCookie = sessionCookie(changed)
      const after = JSON.parse(fs.readFileSync(authPath, 'utf8'))
      expect(after.passwordVersion).toBe(mid.passwordVersion + 1)
      expect(after.passwordHash).not.toBe(mid.passwordHash)
      expect(after.passwordChangedAt).toBeGreaterThanOrEqual(mid.passwordChangedAt)
      expect(after.sessionSecret).toBe(mid.sessionSecret)
      expect(changed.text).not.toContain(after.passwordHash)

      expect((await call(ctx.wb, 'GET', '/api/accounts', { headers: { cookie: secondCookie } })).status).toBe(401)
      expect((await call(ctx.wb, 'GET', '/api/accounts', { headers: { cookie: freshCookie } })).status).toBe(200)
      expect((await call(ctx.wb, 'GET', '/api/accounts', { headers: { cookie } })).status).toBe(401)
      expect((await call(ctx.wb, 'POST', '/api/auth/login', { body: { username: 'root-admin', password: ADMIN.password } })).status).toBe(401)
      expect((await call(ctx.wb, 'POST', '/api/auth/login', { body: { username: 'root-admin', password: 'new-secret-456' } })).status).toBe(200)
    } finally {
      await ctx.close()
    }
  })

  it('defaults to remote 0.0.0.0 access, accepts remote Hosts and enforces same-origin Origin', async () => {
    const savedHost = process.env.OCW_HOST
    const savedPort = process.env.OCW_PORT
    delete process.env.OCW_HOST
    delete process.env.OCW_PORT
    try {
      const cfg = defaultConfig()
      expect(cfg.host).toBe('0.0.0.0')
      expect(cfg.port).toBe(4310)
      expect(cfg.authPath.endsWith('auth.json')).toBe(true)
    } finally {
      if (savedHost === undefined) delete process.env.OCW_HOST
      else process.env.OCW_HOST = savedHost
      if (savedPort === undefined) delete process.env.OCW_PORT
      else process.env.OCW_PORT = savedPort
    }
    expect(defaultConfig({ dataDir: path.join(tempDir(), 'd'), host: '127.0.0.1' }).host).toBe('127.0.0.1')

    const compose = fs.readFileSync(path.join(process.cwd(), 'compose.yaml'), 'utf8')
    expect(compose).toContain('${OCW_PUBLISH_HOST:-0.0.0.0}:${OCW_PUBLISH_PORT:-4310}:4310')
    const envExample = fs.readFileSync(path.join(process.cwd(), '.env.example'), 'utf8')
    expect(envExample).toContain('OCW_PUBLISH_HOST')
    expect(envExample).toContain('0.0.0.0')

    const ctx = await setup()
    try {
      const remoteSetup = await call(ctx.wb, 'POST', '/api/auth/setup', {
        body: ADMIN,
        url: 'http://192.168.1.20:4310/api/auth/setup',
        headers: { origin: 'http://192.168.1.20:4310' },
      })
      expect(remoteSetup.status).toBe(200)
      const remoteLogin = await call(ctx.wb, 'POST', '/api/auth/login', {
        body: ADMIN,
        url: 'http://192.168.1.20:4310/api/auth/login',
        headers: { origin: 'http://192.168.1.20:4310' },
      })
      expect(remoteLogin.status).toBe(200)
      const remoteCookie = sessionCookie(remoteLogin)
      expect((await call(ctx.wb, 'GET', '/api/accounts', { url: 'http://192.168.1.20:4310/api/accounts', headers: { cookie: remoteCookie } })).status).toBe(200)

      const domainHealth = await call(ctx.wb, 'GET', '/api/health', {
        url: 'https://ocw.example.com/api/health',
        headers: { origin: 'https://ocw.example.com' },
      })
      expect(domainHealth.status).toBe(200)
      expect((await call(ctx.wb, 'GET', '/api/health', { headers: { origin: 'http://127.0.0.1:4310' } })).status).toBe(200)
      expect((await call(ctx.wb, 'GET', '/api/health', { headers: { origin: 'http://evil.example' } })).status).toBe(403)
      expect((await call(ctx.wb, 'GET', '/api/health', { headers: { origin: 'not-a-url' } })).status).toBe(403)
      expect(
        (await call(ctx.wb, 'POST', '/api/auth/login', { headers: { origin: 'http://evil.example' }, body: ADMIN })).status,
      ).toBe(403)
      expect((await call(ctx.wb, 'GET', '/api/accounts', { headers: { cookie: remoteCookie, origin: 'http://evil.example' } })).status).toBe(403)
      expect((await call(ctx.wb, 'GET', '/api/health')).status).toBe(200)
    } finally {
      await ctx.close()
    }
  })

  it('web API helper signals unauthorized for protected account updates but not login failures', async () => {
    const events: string[] = []
    const fakeWindow = new EventTarget()
    fakeWindow.addEventListener('ocw:unauthorized', () => events.push('unauthorized'))
    const originalWindow = (globalThis as any).window
    const originalFetch = globalThis.fetch
    ;(globalThis as any).window = fakeWindow
    try {
      globalThis.fetch = (async (input: any) => {
        const url = String(typeof input === 'string' ? input : input?.url ?? '')
        const error = url.includes('/api/auth/login') ? '用户名或密码错误' : '未登录或登录已过期'
        return new Response(JSON.stringify({ error }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        })
      }) as typeof fetch
      await expect(webUpdateAccount({ currentPassword: ADMIN.password, newPassword: 'new-secret-456' })).rejects.toThrow('未登录或登录已过期')
      expect(events).toEqual(['unauthorized'])
      events.length = 0
      await expect(webLogin('admin', 'wrong-password', false)).rejects.toThrow('用户名或密码错误')
      expect(events).toEqual([])
    } finally {
      globalThis.fetch = originalFetch
      if (originalWindow === undefined) delete (globalThis as any).window
      else (globalThis as any).window = originalWindow
    }
  })
})
