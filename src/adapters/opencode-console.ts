import type { AccountRef, AdapterContext, BudgetInfo, QuotaAdapter, QuotaMeter, QuotaSnapshot } from '../core/types'
import { deriveStatus } from '../core/status'
import { QuotaFetchError, authErrorMessage, isCloudflareGateway } from '../core/errors'
import { assertStatusOk, httpGet, parseGoUsage, parseJson, parseResetsAt } from './common'
import type { HttpResult } from './common'

export interface OpencodeConsoleAdapterOptions {
  /** Override for Console server (default: credential metadata.server, else https://opencode.ai/console). */
  consoleBaseUrl?: string
  /** Override for Go origin (default: origin of Console server). */
  goBaseUrl?: string
  timeoutMs?: number
}

const DEFAULT_CONSOLE_SERVER = 'https://opencode.ai/console'

interface RawBudget {
  ruleID?: string
  limitDollars?: number
  spentDollars?: number
  scope?: string
  coverage?: string
  resetsAt?: string
}

export class OpencodeConsoleAdapter implements QuotaAdapter {
  readonly id = 'opencode'
  readonly label = 'OpenCode Console'
  private readonly timeoutMs: number

  constructor(private readonly options: OpencodeConsoleAdapterOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 15000
  }

  match(account: AccountRef, credential?: AdapterContext['credential'] | null): boolean {
    if (credential && credential.kind !== 'oauth' && credential.kind !== 'key') return false
    return account.integrationId === 'opencode' && (account.credentialType === 'oauth' || account.credentialType === 'key')
  }

  private resolveServer(metadata: Record<string, unknown>): string {
    if (this.options.consoleBaseUrl) return this.options.consoleBaseUrl.replace(/\/+$/, '')
    const raw = typeof metadata.server === 'string' && metadata.server ? metadata.server : DEFAULT_CONSOLE_SERVER
    return raw
      .replace(/^https:\/\/console\.opencode\.ai(?=\/|$)/, DEFAULT_CONSOLE_SERVER)
      .replace(/\/+$/, '')
  }

  private resolveGoOrigin(server: string): string {
    if (this.options.goBaseUrl) return this.options.goBaseUrl.replace(/\/+$/, '')
    return new URL(server).origin
  }

  private headers(token: string, userAgent: string, extra: Record<string, string>): Record<string, string> {
    return { authorization: `Bearer ${token}`, accept: 'application/json', 'user-agent': userAgent, ...extra }
  }

  private async readBudgets(url: string, headers: Record<string, string>, now: number): Promise<{ budgets: BudgetInfo[]; meters: QuotaMeter[] }> {
    const result: HttpResult = await httpGet(url, headers, this.timeoutMs)
    if (result.status === 403 && !isCloudflareGateway(403, result.text)) {
      return { budgets: [], meters: [] }
    }
    if (result.status === 403 && isCloudflareGateway(403, result.text)) {
      throw new QuotaFetchError('gateway', '网关拦截（Cloudflare 1010）：请检查 User-Agent 设置或稍后重试', 403)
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
      const budget: BudgetInfo = {
        id: item.ruleID,
        limit: Number.isFinite(limit) ? limit : 0,
        spent: Number.isFinite(spent) ? spent : 0,
        currency: 'USD',
        ...(resetsAt !== undefined ? { resetsAt } : {}),
        ...(item.scope ? { scope: item.scope } : {}),
        ...(item.coverage ? { coverage: item.coverage } : {}),
      }
      budgets.push(budget)
      if (Number.isFinite(limit) && limit > 0 && Number.isFinite(spent)) {
        const percent = (spent / limit) * 100
        const meter: QuotaMeter = {
          key: `budget:${item.ruleID}`,
          label: `预算 ${item.ruleID}`,
          percent,
          limited: spent >= limit,
        }
        if (resetsAt !== undefined) meter.resetsAt = resetsAt
        meters.push(meter)
      }
    }
    return { budgets, meters }
  }

  private async readGo(url: string, headers: Record<string, string>): Promise<QuotaMeter[]> {
    const result = await httpGet(url, headers, this.timeoutMs)
    if (result.status === 403 && !isCloudflareGateway(403, result.text)) {
      return []
    }
    if (result.status === 403 && isCloudflareGateway(403, result.text)) {
      throw new QuotaFetchError('gateway', '网关拦截（Cloudflare 1010）：请检查 User-Agent 设置或稍后重试', 403)
    }
    if (result.status === 401) {
      throw new QuotaFetchError('auth', authErrorMessage(result.text), 401)
    }
    assertStatusOk(result, 'Go 用量接口')
    const json = parseJson(result.text, 'Go 用量')
    return parseGoUsage(json)
  }

  async fetch(account: AccountRef, ctx: AdapterContext): Promise<QuotaSnapshot> {
    if (ctx.credential.kind !== 'oauth' && ctx.credential.kind !== 'key') {
      throw new QuotaFetchError('config', 'OpenCode Console 账号缺少可用凭证')
    }
    const metadata = ctx.credential.kind === 'oauth' ? ctx.credential.metadata ?? {} : {}
    const orgID = metadata.orgID
    if (ctx.credential.kind === 'oauth' && (typeof orgID !== 'string' || !orgID)) {
      throw new QuotaFetchError('config', 'Console OAuth 凭证缺少 workspace 信息（orgID）')
    }
    const server = this.resolveServer(metadata)
    const token = ctx.credential.kind === 'oauth' ? ctx.credential.accessToken : ctx.credential.key
    const budgetUrl = `${server}/api/policies/current-budgets`
    const goUrl = `${this.resolveGoOrigin(server)}/zen/go/v1/usage`

    const budgetHeaders = this.headers(token, ctx.userAgent, typeof orgID === 'string' && orgID ? { 'x-org-id': orgID } : {})
    const budgetsResult = await this.readBudgets(budgetUrl, budgetHeaders, ctx.now)
    let goMeters: QuotaMeter[] = []
    if (typeof orgID === 'string' && orgID) {
      const goHeaders = this.headers(token, ctx.userAgent, { 'x-opencode-org-id': orgID })
      goMeters = await this.readGo(goUrl, goHeaders)
    }
    const meters = [...goMeters, ...budgetsResult.meters]
    return {
      credentialId: account.credentialId,
      integrationId: account.integrationId,
      fetchedAt: ctx.now,
      source: 'official',
      status: deriveStatus(meters),
      meters,
      budgets: budgetsResult.budgets,
      error: null,
    }
  }
}
