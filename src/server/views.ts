import type { AccountRef, QuotaSnapshot } from '../core/types'
import type { Repository } from '../store/repository'
import type { OpenCodeBridge } from '../opencode/bridge'
import type { AdapterRegistry } from '../adapters/registry'
import type { Poller } from '../scheduler/poller'

export interface WorkbenchViewDeps {
  repo: Repository
  bridge: OpenCodeBridge
  registry: AdapterRegistry
  poller: Poller
}

export interface AccountItem {
  credentialId: string
  integrationId: string
  label: string
  credentialType: string
  active: boolean
  firstSeenAt: number
  lastSeenAt: number
  readonly: boolean
}

export function accountItem(account: AccountRef): AccountItem {
  return {
    credentialId: account.credentialId,
    integrationId: account.integrationId,
    label: account.label,
    credentialType: account.credentialType,
    active: account.active,
    firstSeenAt: account.firstSeenAt,
    lastSeenAt: account.lastSeenAt,
    readonly: account.readonly,
  }
}

export function accountsResponse(repo: Repository): { items: AccountItem[] } {
  return { items: repo.listAccounts().map(accountItem) }
}

export interface QuotaItemResponse {
  credentialId: string
  integrationId: string
  label: string
  credentialType: string
  active: boolean
  supported: boolean
  snapshot: QuotaSnapshot | null
  stale: boolean
}

export interface QuotasResponse {
  generatedAt: number
  pollIntervalMs: number
  staleAfterMs: number
  items: QuotaItemResponse[]
}

export function quotasResponse(deps: WorkbenchViewDeps): QuotasResponse {
  const now = Date.now()
  const settings = deps.repo.getSettings()
  const pollIntervalMs = Math.max(50, settings.pollIntervalMs)
  const staleAfterMs = 3 * pollIntervalMs
  const accounts = deps.repo.listAccounts()
  const latest = deps.repo.getLatestSnapshots()
  const items: QuotaItemResponse[] = accounts.map((account) => {
    const snapshot = latest.get(account.credentialId) ?? null
    return {
      credentialId: account.credentialId,
      integrationId: account.integrationId,
      label: account.label,
      credentialType: account.credentialType,
      active: account.active,
      supported: deps.registry.isSupported(account),
      snapshot,
      stale: snapshot ? now - snapshot.fetchedAt > staleAfterMs : false,
    }
  })
  return { generatedAt: now, pollIntervalMs, staleAfterMs, items }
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

export function alertEventsResponse(repo: Repository, limit = 50): { items: AlertEventItem[] } {
  return { items: repo.listAlertEvents(limit) }
}

export async function healthResponse(deps: WorkbenchViewDeps & { version?: string }): Promise<Record<string, unknown>> {
  const opencode = await deps.bridge.checkConnection()
  const settings = deps.repo.getSettings()
  return {
    ok: true,
    version: deps.version ?? '0.1.0',
    opencode,
    adapters: deps.repo.listPollStates(),
    poller: { ...deps.poller.getStatus(), intervalMs: settings.pollIntervalMs },
    settings: {
      pollIntervalMs: settings.pollIntervalMs,
      notifyEnabled: settings.notifyEnabled,
      debugRawSnapshots: settings.debugRawSnapshots,
    },
    now: Date.now(),
  }
}
