import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { AuthStore, type AuthRecord } from './store'

export const SESSION_COOKIE = 'ocw_session'
export const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const REMEMBER_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const MIN_PASSWORD_LENGTH = 8
export const MAX_PASSWORD_LENGTH = 200
export const MAX_USERNAME_LENGTH = 64
export const MAX_LOGIN_FAILURES = 5
export const LOGIN_LOCK_MS = 60 * 1000

const SCRYPT_N = 16384
const SCRYPT_R = 8
const SCRYPT_P = 1
const SCRYPT_KEYLEN = 64

export class AuthError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'AuthError'
  }
}

export interface AuthStatus {
  requiresSetup: boolean
  authenticated: boolean
  username?: string
}

export interface IssuedSession {
  token: string
  maxAgeSeconds: number
}

export interface AuthUserView {
  username: string
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex')
  const derived = scryptSync(password, salt, SCRYPT_KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: 64 * 1024 * 1024 })
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived.toString('hex')}`
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const n = Number(parts[1])
  const r = Number(parts[2])
  const p = Number(parts[3])
  const salt = parts[4]
  const expected = Buffer.from(parts[5], 'hex')
  if (!Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p) || !salt || expected.length === 0) return false
  try {
    const derived = scryptSync(password, salt, expected.length, { N: n, r, p, maxmem: 64 * 1024 * 1024 })
    return derived.length === expected.length && timingSafeEqual(derived, expected)
  } catch {
    return false
  }
}

export function validateUsername(raw: unknown): string {
  if (typeof raw !== 'string') throw new AuthError(400, '用户名不能为空')
  const username = raw.trim()
  if (!username) throw new AuthError(400, '用户名不能为空')
  if (username.length > MAX_USERNAME_LENGTH) throw new AuthError(400, `用户名不能超过 ${MAX_USERNAME_LENGTH} 个字符`)
  if (/[\u0000-\u001f\u007f]/.test(username)) throw new AuthError(400, '用户名不能包含控制字符')
  return username
}

export function validatePassword(raw: unknown, label = '密码'): string {
  if (typeof raw !== 'string') throw new AuthError(400, `${label}不能为空`)
  if (raw.length < MIN_PASSWORD_LENGTH) throw new AuthError(400, `${label}至少需要 ${MIN_PASSWORD_LENGTH} 个字符`)
  if (raw.length > MAX_PASSWORD_LENGTH) throw new AuthError(400, `${label}不能超过 ${MAX_PASSWORD_LENGTH} 个字符`)
  return raw
}

function signPayload(payloadPart: string, secret: string): string {
  return createHmac('sha256', secret).update(payloadPart).digest('base64url')
}

function safeEqualString(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

export interface AuthServiceOptions {
  store: AuthStore
  now?: () => number
}

export class AuthService {
  private readonly store: AuthStore
  private readonly now: () => number
  private readonly failures = new Map<string, { count: number; lockedUntil: number }>()

  constructor(options: AuthServiceOptions) {
    this.store = options.store
    this.now = options.now ?? (() => Date.now())
  }

  private currentRecord(): AuthRecord | null {
    return this.store.read()
  }

  private signSession(record: AuthRecord, ttlMs: number): string {
    const issuedAt = this.now()
    const payload = { v: record.passwordVersion, iat: issuedAt, exp: issuedAt + ttlMs }
    const payloadPart = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
    const signature = signPayload(payloadPart, record.sessionSecret)
    return `v1.${payloadPart}.${signature}`
  }

  private verifySession(record: AuthRecord, token: string | undefined | null): boolean {
    if (!token) return false
    const parts = token.split('.')
    if (parts.length !== 3 || parts[0] !== 'v1') return false
    const [, payloadPart, signature] = parts
    const expected = signPayload(payloadPart, record.sessionSecret)
    if (!safeEqualString(signature, expected)) return false
    let payload: unknown
    try {
      payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'))
    } catch {
      return false
    }
    if (!payload || typeof payload !== 'object') return false
    const p = payload as { v?: unknown; exp?: unknown; iat?: unknown }
    if (typeof p.v !== 'number' || p.v !== record.passwordVersion) return false
    if (typeof p.exp !== 'number' || !Number.isFinite(p.exp)) return false
    if (typeof p.iat !== 'number' || !Number.isFinite(p.iat)) return false
    return p.exp > this.now()
  }

  hasValidSession(token: string | undefined | null): AuthRecord | null {
    const record = this.currentRecord()
    if (!record) return null
    return this.verifySession(record, token) ? record : null
  }

  status(token: string | undefined | null): AuthStatus {
    const record = this.currentRecord()
    if (!record) return { requiresSetup: true, authenticated: false }
    if (this.verifySession(record, token)) {
      return { requiresSetup: false, authenticated: true, username: record.username }
    }
    return { requiresSetup: false, authenticated: false }
  }

  setup(input: { username?: unknown; password?: unknown }): { user: AuthUserView; token: string; maxAgeSeconds: number } {
    if (this.currentRecord()) throw new AuthError(409, '已完成初始化，请直接登录')
    if (this.store.exists()) throw new AuthError(409, '已完成初始化，请直接登录')
    const username = validateUsername(input.username)
    const password = validatePassword(input.password)
    const now = this.now()
    const record: AuthRecord = {
      version: 1,
      username,
      passwordHash: hashPassword(password),
      sessionSecret: randomBytes(32).toString('hex'),
      passwordVersion: 1,
      createdAt: now,
      passwordChangedAt: now,
    }
    this.store.write(record)
    const token = this.signSession(record, DEFAULT_SESSION_TTL_MS)
    return { user: { username }, token, maxAgeSeconds: DEFAULT_SESSION_TTL_MS / 1000 }
  }

  login(input: { username?: unknown; password?: unknown; remember?: unknown }, clientKey = 'local'): { user: AuthUserView; token: string; maxAgeSeconds: number } {
    const rawUsername = typeof input.username === 'string' ? input.username : ''
    const username = rawUsername.trim()
    const password = typeof input.password === 'string' ? input.password : ''
    const rateKey = `${clientKey}|${username.toLowerCase()}`
    const now = this.now()
    let entry = this.failures.get(rateKey)
    if (entry && entry.lockedUntil > now) {
      throw new AuthError(429, '登录失败次数过多，请稍后再试')
    }
    if (entry && entry.lockedUntil > 0 && entry.lockedUntil <= now) {
      this.failures.delete(rateKey)
      entry = undefined
    }
    const record = this.currentRecord()
    const valid = Boolean(record) && Boolean(username) && Boolean(password) && record!.username === username && verifyPassword(password, record!.passwordHash)
    if (!valid) {
      if (record && username !== record.username) {
        // Run a dummy derivation so unknown-user attempts take similar time.
        verifyPassword(password || 'x', record.passwordHash)
      }
      const nextCount = (entry?.count ?? 0) + 1
      if (nextCount >= MAX_LOGIN_FAILURES) {
        this.failures.set(rateKey, { count: nextCount, lockedUntil: now + LOGIN_LOCK_MS })
      } else {
        this.failures.set(rateKey, { count: nextCount, lockedUntil: 0 })
      }
      throw new AuthError(401, '用户名或密码错误')
    }
    this.failures.delete(rateKey)
    const remember = input.remember === true
    const ttlMs = remember ? REMEMBER_SESSION_TTL_MS : DEFAULT_SESSION_TTL_MS
    const token = this.signSession(record!, ttlMs)
    return { user: { username: record!.username }, token, maxAgeSeconds: ttlMs / 1000 }
  }

  changeAccount(
    token: string | undefined | null,
    input: { currentPassword?: unknown; username?: unknown; newPassword?: unknown },
  ): { user: AuthUserView; token: string; maxAgeSeconds: number } {
    const record = this.hasValidSession(token)
    if (!record) throw new AuthError(401, '未登录或登录已过期')
    if (typeof input.currentPassword !== 'string' || !input.currentPassword) {
      throw new AuthError(400, '请输入当前密码')
    }
    if (!verifyPassword(input.currentPassword, record.passwordHash)) {
      throw new AuthError(400, '当前密码不正确')
    }
    const hasUsername = input.username !== undefined
    const hasPassword = input.newPassword !== undefined
    if (!hasUsername && !hasPassword) throw new AuthError(400, '请提供新的用户名或密码')
    const nextUsername = hasUsername ? validateUsername(input.username) : record.username
    const nextPassword = hasPassword ? validatePassword(input.newPassword, '新密码') : null
    const now = this.now()
    const nextRecord: AuthRecord = {
      ...record,
      username: nextUsername,
      passwordHash: nextPassword ? hashPassword(nextPassword) : record.passwordHash,
      passwordVersion: nextPassword ? record.passwordVersion + 1 : record.passwordVersion,
      passwordChangedAt: nextPassword ? now : record.passwordChangedAt,
    }
    this.store.write(nextRecord)
    const tokenNext = this.signSession(nextRecord, DEFAULT_SESSION_TTL_MS)
    return { user: { username: nextUsername }, token: tokenNext, maxAgeSeconds: DEFAULT_SESSION_TTL_MS / 1000 }
  }
}

