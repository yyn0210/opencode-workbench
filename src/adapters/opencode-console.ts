import type { AccountRef, AdapterContext, QuotaAdapter, QuotaSnapshot } from '../core/types'
import { deriveStatus } from '../core/status'
import { QuotaFetchError } from '../core/errors'
import type { ConsoleApiClient } from '../console/client'

/**
 * Quota adapter for one OpenCode Console account represented by a Console API key.
 * Reads:
 *  - GET /zen/go/v1/usage            (Go allowance: rolling/weekly/monthly)
 *  - GET /console/api/policies/current-budgets (Console spend budgets)
 * Both authenticated with the read-only Console API key as Bearer token.
 */
export class ConsoleKeyAdapter implements QuotaAdapter {
  readonly id = 'opencode-console'
  readonly label = 'OpenCode Console API'

  constructor(private readonly client: ConsoleApiClient) {}

  match(account: AccountRef, credential?: AdapterContext['credential'] | null): boolean {
    if (credential && credential.kind !== 'console_key') return false
    return account.integrationId === 'opencode' && account.credentialType === 'key'
  }

  async fetch(account: AccountRef, ctx: AdapterContext): Promise<QuotaSnapshot> {
    if (ctx.credential.kind !== 'console_key') {
      throw new QuotaFetchError('config', '账号缺少 Console API key 凭证')
    }
    const apiKey = ctx.credential.key
    const goMeters = await this.client.goUsageMeters(apiKey)
    const budgets = await this.client.readBudgets(apiKey)
    const meters = [...goMeters, ...budgets.meters]
    return {
      credentialId: account.credentialId,
      integrationId: account.integrationId,
      fetchedAt: ctx.now,
      source: 'official',
      status: deriveStatus(meters),
      meters,
      budgets: budgets.budgets,
      error: null,
    }
  }
}
