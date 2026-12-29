import type { AccountRef, AdapterCredential, QuotaAdapter } from '../core/types'
import type { ConsoleApiClient } from '../console/client'
import { ConsoleKeyAdapter } from './opencode-console'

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

export function createDefaultAdapters(client: ConsoleApiClient): QuotaAdapter[] {
  return [new ConsoleKeyAdapter(client)]
}
