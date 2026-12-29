import type { AccountMeta, AccountRef, QuotaSnapshot } from '../core/types'
import type { Repository } from '../store/repository'
import type { AdapterRegistry } from '../adapters/registry'
import type { Poller } from '../scheduler/poller'
import type { NotificationService } from '../notifications/service'

export interface WorkbenchViewDeps {
  repo: Repository
  registry: AdapterRegistry
  poller: Poller
  notifications: NotificationService
}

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

export function accountItem(account: AccountRef, meta?: AccountMeta): AccountItem {
  return {
    credentialId: account.credentialId,
    integrationId: account.integrationId,
    name: account.label,
    label: account.label,
    credentialType: account.credentialType,
    active: account.active,
    firstSeenAt: account.firstSeenAt,
    lastSeenAt: account.lastSeenAt,
    readonly: account.readonly || meta?.source === 'env',
    workspaceId: meta?.workspaceId ?? null,
    workspaceName: meta?.workspaceName ?? null,
    identity: meta?.identity ?? null,
    keyId: meta?.keyId ?? null,
    keyPrefix: meta?.keyPrefix ?? null,
    credentialKind: meta?.credentialKind ?? null,
    effectiveRole: meta?.effectiveRole ?? null,
    permissions: meta?.permissions ?? null,
    scopes: meta?.scopes ?? [],
    expiresAt: meta?.expiresAt ?? null,
    source: meta?.source ?? 'file',
    lastError: meta?.lastError ?? null,
    updatedAt: meta?.updatedAt ?? null,
  }
}

export function accountsResponse(repo: Repository): { items: AccountItem[] } {
  const metas = repo.listAccountMeta()
  return { items: repo.listAccounts().map((account) => accountItem(account, metas.get(account.credentialId))) }
}

export interface QuotaItemResponse extends AccountItem {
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
  const metas = deps.repo.listAccountMeta()
  const accounts = deps.repo.listAccounts()
  const latest = deps.repo.getLatestSnapshots()
  const items: QuotaItemResponse[] = accounts.map((account) => {
    const snapshot = latest.get(account.credentialId) ?? null
    return {
      ...accountItem(account, metas.get(account.credentialId)),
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

export const HEALTH_VERSION = '0.1.0'

export async function healthResponse(deps: WorkbenchViewDeps & { version?: string }): Promise<Record<string, unknown>> {
  const settings = deps.repo.getSettings()
  const accounts = deps.repo.listAccounts()
  const metas = deps.repo.listAccountMeta()
  let workspaceCount = 0
  for (const a of accounts) {
    const meta = metas.get(a.credentialId)
    if (meta?.workspaceId) workspaceCount += 1
  }
  let channels: { total: number; enabled: number; selected: number } = { total: 0, enabled: 0, selected: 0 }
  try {
    const items = deps.notifications.listChannels()
    channels = {
      total: items.length,
      enabled: items.filter((c) => c.enabled).length,
      selected: items.filter((c) => c.enabled && c.selected).length,
    }
  } catch {
    // channel store errors must not break health
  }
  return {
    ok: true,
    version: deps.version ?? HEALTH_VERSION,
    mode: 'console-api-key',
    accounts: { total: accounts.length, withWorkspace: workspaceCount },
    adapters: deps.repo.listPollStates(),
    poller: { ...deps.poller.getStatus(), intervalMs: settings.pollIntervalMs },
    settings: {
      pollIntervalMs: settings.pollIntervalMs,
      notifyEnabled: settings.notifyEnabled,
      debugRawSnapshots: settings.debugRawSnapshots,
    },
    channels,
    now: Date.now(),
  }
}
