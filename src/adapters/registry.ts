import type { WorkbenchConfig } from '../core/config'
import type { AccountRef, AdapterCredential, QuotaAdapter } from '../core/types'
import { OpencodeGoAdapter } from './opencode-go'
import { OpencodeConsoleAdapter } from './opencode-console'

export class AdapterRegistry {
  constructor(private readonly adapters: QuotaAdapter[]) {}

  all(): QuotaAdapter[] {
    return this.adapters
  }

  find(account: AccountRef, credential?: AdapterCredential | null): QuotaAdapter | null {
    return this.adapters.find((adapter) => adapter.match(account, credential ?? null)) ?? null
  }

  isSupported(account: AccountRef): boolean {
    return this.find(account, null) !== null
  }
}

export function createDefaultAdapters(config: WorkbenchConfig): QuotaAdapter[] {
  const timeoutMs = config.requestTimeoutMs
  return [
    new OpencodeGoAdapter({ baseUrl: config.goBaseUrl, timeoutMs }),
    new OpencodeConsoleAdapter({
      consoleBaseUrl: config.consoleBaseUrl,
      goBaseUrl: config.goBaseUrl,
      timeoutMs,
    }),
  ]
}
