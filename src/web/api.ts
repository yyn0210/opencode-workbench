export interface AccountItem {
  credentialId: string
  integrationId: string
  name: string
  label: string
  credentialType: string
  active: boolean
  firstSeenAt: number
  lastSeenAt: number
  readonly: boolean
  workspaceId: string | null
  workspaceName: string | null
  identity: string | null
  keyId: string | null
  keyPrefix: string | null
  credentialKind: string | null
  effectiveRole: string | null
  permissions: string | null
  scopes: string[]
  expiresAt: number | null
  source: 'file' | 'env'
  lastError: string | null
  updatedAt: number | null
}

export interface QuotaMeter {
  key: string
  label: string
  percent: number
  limited: boolean
  resetsAt?: number
}

export interface BudgetInfo {
  id: string
  limit: number
  spent: number
  currency: string
  resetsAt?: number
  scope?: string
  coverage?: string
}

export interface QuotaSnapshot {
  credentialId: string
  integrationId: string
  fetchedAt: number
  source: string
  status: string
  meters: QuotaMeter[]
  budgets: BudgetInfo[]
  error: string | null
}

export interface QuotaItem extends AccountItem {
  supported: boolean
  snapshot: QuotaSnapshot | null
  stale: boolean
}

export interface QuotasResponse {
  generatedAt: number
  pollIntervalMs: number
  staleAfterMs: number
  items: QuotaItem[]
}

export interface AlertRule {
  id: number
  credentialId: string | null
  meterKey: string
  threshold: number
  severity: 'warning' | 'critical'
  enabled: boolean
}

export interface AlertEventItem {
  id: number
  ruleId: number
  credentialId: string
  integrationId?: string
  label?: string
  meterKey: string
  severity?: string
  threshold?: number
  value: number
  source: string
  triggeredAt: number
  resetAt: number | null
  windowKey: string
}

export interface WorkbenchSettings {
  pollIntervalMs: number
  notifyEnabled: boolean
  debugRawSnapshots: boolean
}

export interface EmailChannelConfigView {
  host: string
  port: number
  secure: boolean
  username: string
  from: string
  to: string[]
  hasPassword: boolean
}

export interface WecomChannelConfigView {
  hasWebhook: boolean
  webhookUrlMasked: string
}

export interface NotificationDeliveryItem {
  id: number
  channelId: string
  channelName: string
  channelType: 'email' | 'wecom'
  kind: 'alert' | 'test'
  eventId: number | null
  status: 'sent' | 'failed'
  error: string | null
  summary: string
  attemptedAt: number
}

export interface NotificationChannelItem {
  id: string
  name: string
  type: 'email' | 'wecom'
  enabled: boolean
  selected: boolean
  config: EmailChannelConfigView | WecomChannelConfigView
  createdAt: number
  updatedAt: number
  lastDelivery: NotificationDeliveryItem | null
}

export interface NotificationTestResult {
  ok: boolean
  error?: string
  delivery: NotificationDeliveryItem
}

export interface AuthStatus {
  requiresSetup: boolean
  authenticated: boolean
  username?: string
}

export interface AuthUser {
  username: string
}

export interface AuthSessionResponse {
  ok: boolean
  user: AuthUser
}

export interface PollState {
  adapterId: string
  lastSuccessAt: number | null
  lastError: string | null
  consecutiveFailures: number
}

export interface HealthResponse {
  ok: boolean
  version: string
  mode: string
  accounts: { total: number; withWorkspace: number }
  adapters: PollState[]
  poller: { running: boolean; intervalMs: number; lastPollAt: number | null; nextPollAt: number | null }
  settings: WorkbenchSettings
  channels?: { total: number; enabled: number; selected: number }
  now: number
}

export interface TokenTotals {
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  total: number
}

export interface LocalUsageProvider {
  providerId: string
  requests: number
  cost: number
  tokens: TokenTotals
  lastUsedAt: number | null
  lastModelId: string | null
  models: { modelId: string; requests: number; cost: number; tokens: TokenTotals }[]
}

export interface LocalUsage {
  range: '7d' | '30d' | '90d'
  from: number
  to: number
  label: string
  available: boolean
  error: string | null
  totals: { requests: number; cost: number; tokens: TokenTotals }
  providers: LocalUsageProvider[]
}

async function parseError(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string; message?: string }
    return data.error || data.message || `HTTP ${res.status}`
  } catch {
    return `HTTP ${res.status}`
  }
}

const PUBLIC_AUTH_PATHS = new Set(['/api/auth/status', '/api/auth/setup', '/api/auth/login', '/api/auth/logout'])

function notifyUnauthorized(path: string): void {
  const pathname = path.split('?')[0]
  if (PUBLIC_AUTH_PATHS.has(pathname)) return
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('ocw:unauthorized'))
}

export async function api<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: { accept: 'application/json' } })
  if (!res.ok) {
    if (res.status === 401) notifyUnauthorized(path)
    throw new Error(await parseError(res))
  }
  return (await res.json()) as T
}

export async function postJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { method: 'POST', headers: { accept: 'application/json' } })
  if (!res.ok) {
    if (res.status === 401) notifyUnauthorized(path)
    throw new Error(await parseError(res))
  }
  return (await res.json()) as T
}

async function postPublic<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(await parseError(res))
  return (await res.json()) as T
}

export function authStatus(): Promise<AuthStatus> {
  return api<AuthStatus>('/api/auth/status')
}

export function setupAdmin(username: string, password: string): Promise<AuthSessionResponse> {
  return postPublic<AuthSessionResponse>('/api/auth/setup', { username, password })
}

export function login(username: string, password: string, remember: boolean): Promise<AuthSessionResponse> {
  return postPublic<AuthSessionResponse>('/api/auth/login', { username, password, remember })
}

export function logout(): Promise<{ ok: boolean }> {
  return postPublic<{ ok: boolean }>('/api/auth/logout', {})
}

export function updateAccount(input: {
  currentPassword: string
  username?: string
  newPassword?: string
}): Promise<AuthSessionResponse> {
  return writeApi<AuthSessionResponse>('/api/auth/account', 'POST', input)
}

export async function writeApi<T>(path: string, method: 'POST' | 'PATCH' | 'DELETE' | 'PUT', body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'x-ocw-confirm': 'true',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) {
    if (res.status === 401) notifyUnauthorized(path)
    throw new Error(await parseError(res))
  }
  return (await res.json()) as T
}

export function formatTime(ms: number | null | undefined): string {
  if (!ms) return '—'
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}

export function formatAgo(ms: number, now: number = Date.now()): string {
  const diff = Math.max(0, now - ms)
  const sec = Math.floor(diff / 1000)
  if (sec < 60) return `${sec} 秒前`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min} 分钟前`
  const hour = Math.floor(min / 60)
  if (hour < 24) return `${hour} 小时前`
  return `${Math.floor(hour / 24)} 天前`
}

export function formatCountdown(ms: number | undefined, now: number = Date.now()): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '重置时间未知'
  const diff = ms - now
  if (diff <= 0) return '已到重置时间'
  const totalMin = Math.ceil(diff / 60000)
  const d = Math.floor(totalMin / 1440)
  const h = Math.floor((totalMin % 1440) / 60)
  const m = totalMin % 60
  if (d > 0) return `${d} 天 ${h} 小时后重置`
  if (h > 0) return `${h} 小时 ${m} 分钟后重置`
  return `${m} 分钟后重置`
}

export const STATUS_LABEL: Record<string, string> = {
  healthy: '充足',
  warning: '预警',
  critical: '严重',
  exhausted: '耗尽',
  unknown: '未知',
}

export function statusLabel(status: string): string {
  return STATUS_LABEL[status] ?? status
}

export function sourceLabel(source: string): string {
  if (source === 'official') return '官方'
  if (source === 'opencode_local') return 'opencode'
  return source
}

export function formatMoney(value: number): string {
  return `$${value.toFixed(2)}`
}
