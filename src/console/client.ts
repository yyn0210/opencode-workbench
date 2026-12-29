import { QuotaFetchError, authErrorMessage, isCloudflareGateway } from '../core/errors'
import type { BudgetInfo, QuotaMeter } from '../core/types'
import { assertStatusOk, httpGet, parseGoUsage, parseJson, parseResetsAt } from '../adapters/common'

export interface ConsoleApiClientOptions {
  consoleBaseUrl: string
  goBaseUrl: string
  timeoutMs: number
  userAgent: string
}

export interface ConsoleMe {
  workspaceId: string
  workspaceName: string
  keyId: string
  keyPrefix: string
  credentialKind: string
  identity: string
  effectiveRole: string
  permissions: string
  scopes: string[]
  expiresAt: number | null
}

interface RawBudget {
  ruleID?: string
  limitDollars?: number
  spentDollars?: number
  scope?: string
  coverage?: string
  resetsAt?: string
}

/**
 * HTTP client for the OpenCode Console REST API (opencode.ai).
 * Uses a Console read-only API key (oc_sk_...) as Bearer token for every request.
 */
export class ConsoleApiClient {
  readonly consoleBaseUrl: string
  readonly goBaseUrl: string
  readonly timeoutMs: number
  readonly userAgent: string

  constructor(options: ConsoleApiClientOptions) {
    this.consoleBaseUrl = options.consoleBaseUrl.replace(/\/+$/, '')
    this.goBaseUrl = options.goBaseUrl.replace(/\/+$/, '')
    this.timeoutMs = options.timeoutMs
    this.userAgent = options.userAgent
  }

  private headers(apiKey: string, accept = 'application/json'): Record<string, string> {
    return {
      authorization: `Bearer ${apiKey}`,
      accept,
      'user-agent': this.userAgent,
    }
  }

  async me(apiKey: string): Promise<ConsoleMe> {
    const result = await httpGet(`${this.consoleBaseUrl}/api/v2/me`, this.headers(apiKey), this.timeoutMs)
    assertStatusOk(result, 'Console API /api/v2/me')
    const json = parseJson(result.text, 'Console API /api/v2/me') as {
      workspace?: { id?: unknown; name?: unknown }
      credential?: {
        kind?: unknown
        key_id?: unknown
        key_prefix?: unknown
        user?: { email?: unknown }
        service_account?: { name?: unknown }
        expires_at?: unknown
      }
      effective_role?: unknown
      permissions?: unknown
      scopes?: unknown
    }
    const workspaceId = json?.workspace?.id
    const keyId = json?.credential?.key_id
    if (typeof workspaceId !== 'string' || !workspaceId || typeof keyId !== 'string' || !keyId) {
      throw new QuotaFetchError('parse', 'Console API /api/v2/me 响应缺少 workspace 或 credential.key_id')
    }
    const cred = json.credential ?? {}
    let expiresAt: number | null = null
    if (typeof cred.expires_at === 'number' && Number.isFinite(cred.expires_at)) {
      expiresAt = cred.expires_at < 1e12 ? cred.expires_at * 1000 : cred.expires_at
    } else if (typeof cred.expires_at === 'string' && cred.expires_at) {
      const parsed = Date.parse(cred.expires_at)
      if (!Number.isNaN(parsed)) expiresAt = parsed
    }
    const identity =
      typeof cred.user?.email === 'string' && cred.user.email
        ? cred.user.email
        : typeof cred.service_account?.name === 'string' && cred.service_account.name
          ? cred.service_account.name
          : ''
    return {
      workspaceId,
      workspaceName: typeof json.workspace?.name === 'string' ? json.workspace.name : '',
      keyId,
      keyPrefix: typeof cred.key_prefix === 'string' ? cred.key_prefix : '',
      credentialKind: typeof cred.kind === 'string' ? cred.kind : '',
      identity,
      effectiveRole: typeof json.effective_role === 'string' ? json.effective_role : '',
      permissions: typeof json.permissions === 'string' ? json.permissions : '',
      scopes: Array.isArray(json.scopes) ? json.scopes.filter((s): s is string => typeof s === 'string') : [],
      expiresAt,
    }
  }

  async goUsageMeters(apiKey: string): Promise<QuotaMeter[]> {
    const result = await httpGet(`${this.goBaseUrl}/zen/go/v1/usage`, this.headers(apiKey), this.timeoutMs)
    if (result.status === 403) {
      if (isCloudflareGateway(403, result.text)) {
        throw new QuotaFetchError('gateway', '网关拦截（Cloudflare 1010）：请检查 User-Agent 设置或稍后重试', 403)
      }
      return []
    }
    assertStatusOk(result, 'Go 用量接口')
    const json = parseJson(result.text, 'Go 用量')
    return parseGoUsage(json)
  }

  async readBudgets(apiKey: string): Promise<{ budgets: BudgetInfo[]; meters: QuotaMeter[] }> {
    const result = await httpGet(`${this.consoleBaseUrl}/api/policies/current-budgets`, this.headers(apiKey), this.timeoutMs)
    if (result.status === 403) {
      if (isCloudflareGateway(403, result.text)) {
        throw new QuotaFetchError('gateway', '网关拦截（Cloudflare 1010）：请检查 User-Agent 设置或稍后重试', 403)
      }
      return { budgets: [], meters: [] }
    }
    assertStatusOk(result, 'Console budgets 接口')
    const parsed = parseJson(result.text, 'Console budgets')
    if (!Array.isArray(parsed)) throw new QuotaFetchError('parse', 'Console budgets 响应不是数组')
    const budgets: BudgetInfo[] = []
    const meters: QuotaMeter[] = []
    for (const item of parsed as RawBudget[]) {
      if (!item || typeof item.ruleID !== 'string') continue
      const limit = typeof item.limitDollars === 'number' && Number.isFinite(item.limitDollars) ? item.limitDollars : NaN
      const spent = typeof item.spentDollars === 'number' && Number.isFinite(item.spentDollars) ? item.spentDollars : NaN
      const resetsAt = parseResetsAt(item.resetsAt)
      budgets.push({
        id: item.ruleID,
        limit: Number.isFinite(limit) ? limit : 0,
        spent: Number.isFinite(spent) ? spent : 0,
        currency: 'USD',
        ...(resetsAt !== undefined ? { resetsAt } : {}),
        ...(item.scope ? { scope: item.scope } : {}),
        ...(item.coverage ? { coverage: item.coverage } : {}),
      })
      if (Number.isFinite(limit) && limit > 0 && Number.isFinite(spent)) {
        const meter: QuotaMeter = {
          key: `budget:${item.ruleID}`,
          label: `预算 ${item.ruleID}`,
          percent: (spent / limit) * 100,
          limited: spent >= limit,
        }
        if (resetsAt !== undefined) meter.resetsAt = resetsAt
        meters.push(meter)
      }
    }
    return { budgets, meters }
  }

  async exportUsage(apiKey: string, range: '7d' | '30d' | '90d'): Promise<string> {
    const url = `${this.consoleBaseUrl}/api/v2/usage/export?range=${range}`
    const result = await httpGet(url, this.headers(apiKey, 'text/csv'), this.timeoutMs)
    if (result.status === 200) return result.text
    if (isCloudflareGateway(result.status, result.text)) {
      throw new QuotaFetchError('gateway', '网关拦截（Cloudflare 1010）：请检查 User-Agent 设置或稍后重试', result.status)
    }
    if (result.status === 401) throw new QuotaFetchError('auth', authErrorMessage(result.text), 401)
    if (result.status === 403) {
      throw new QuotaFetchError('forbidden', '无权限导出用量（需要 Usage › Read，且为 owner 或 admin）', 403)
    }
    if (result.status === 400) throw new QuotaFetchError('http', '用量导出范围无效（仅支持 7d / 30d / 90d）', 400)
    if (result.status === 429) throw new QuotaFetchError('http', '用量导出限流（HTTP 429），请稍后重试', 429)
    if (result.status === 503) throw new QuotaFetchError('http', '用量日报暂不可用（HTTP 503），请稍后重试', 503)
    assertStatusOk(result, 'Console 用量导出')
    return result.text
  }
}
