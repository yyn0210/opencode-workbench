import type { AccountRef, AdapterContext, QuotaAdapter, QuotaSnapshot } from '../core/types'
import { deriveStatus } from '../core/status'
import { QuotaFetchError } from '../core/errors'
import { assertStatusOk, httpGet, parseGoUsage, parseJson } from './common'

export interface OpencodeGoAdapterOptions {
  baseUrl?: string
  timeoutMs?: number
}

export class OpencodeGoAdapter implements QuotaAdapter {
  readonly id = 'opencode-go'
  readonly label = 'OpenCode Go'
  private readonly baseUrl: string
  private readonly timeoutMs: number

  constructor(options: OpencodeGoAdapterOptions = {}) {
    this.baseUrl = (options.baseUrl ?? 'https://opencode.ai').replace(/\/+$/, '')
    this.timeoutMs = options.timeoutMs ?? 15000
  }

  match(account: AccountRef, credential?: AdapterContext['credential'] | null): boolean {
    if (credential && credential.kind !== 'key') return false
    return account.integrationId === 'opencode-go' && account.credentialType === 'key'
  }

  async fetch(account: AccountRef, ctx: AdapterContext): Promise<QuotaSnapshot> {
    if (ctx.credential.kind !== 'key') {
      throw new QuotaFetchError('config', 'OpenCode Go 账号缺少 API key 凭证')
    }
    const url = `${this.baseUrl}/zen/go/v1/usage`
    const result = await httpGet(
      url,
      {
        authorization: `Bearer ${ctx.credential.key}`,
        accept: 'application/json',
        'user-agent': ctx.userAgent,
      },
      this.timeoutMs,
    )
    assertStatusOk(result, 'Go 用量接口')
    const json = parseJson(result.text, 'Go 用量')
    const meters = parseGoUsage(json)
    return {
      credentialId: account.credentialId,
      integrationId: account.integrationId,
      fetchedAt: ctx.now,
      source: 'official',
      status: deriveStatus(meters),
      meters,
      budgets: [],
      error: null,
    }
  }
}
