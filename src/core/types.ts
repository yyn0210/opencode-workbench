export type CredentialType = 'key' | 'oauth' | 'environment' | 'external' | 'unknown'

export interface AccountRef {
  credentialId: string
  integrationId: string
  label: string
  credentialType: CredentialType
  active: boolean
  firstSeenAt: number
  lastSeenAt: number
  readonly: boolean
}

export interface AccountMeta {
  credentialId: string
  keyId: string | null
  keyPrefix: string | null
  credentialKind: string | null
  identity: string | null
  workspaceId: string | null
  workspaceName: string | null
  effectiveRole: string | null
  permissions: string | null
  scopes: string[]
  expiresAt: number | null
  source: 'file' | 'env'
  lastError: string | null
  updatedAt: number
}

export type AdapterCredential = { kind: 'console_key'; key: string }

export type QuotaSource = 'official'
export type QuotaStatus = 'healthy' | 'warning' | 'critical' | 'exhausted' | 'unknown'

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
  source: QuotaSource
  status: QuotaStatus
  meters: QuotaMeter[]
  budgets: BudgetInfo[]
  error: string | null
}

export interface AdapterContext {
  now: number
  credential: AdapterCredential
  signal?: AbortSignal
  userAgent: string
}

export interface QuotaAdapter {
  readonly id: string
  readonly label: string
  match(account: AccountRef, credential?: AdapterCredential | null): boolean
  fetch(account: AccountRef, ctx: AdapterContext): Promise<QuotaSnapshot>
}

export interface AlertRule {
  id: number
  credentialId: string | null
  meterKey: string
  threshold: number
  severity: 'warning' | 'critical'
  enabled: boolean
}

export interface AlertRuleInput {
  id?: number
  credentialId?: string | null
  meterKey: string
  threshold: number
  severity: 'warning' | 'critical'
  enabled?: boolean
}

export interface AlertEventRecord {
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

export interface PollState {
  adapterId: string
  lastSuccessAt: number | null
  lastError: string | null
  consecutiveFailures: number
}

export interface WorkbenchSettings {
  pollIntervalMs: number
  notifyEnabled: boolean
  debugRawSnapshots: boolean
}

export interface TokenTotals {
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  total: number
}

export type UsageRange = '7d' | '30d' | '90d'

export interface UsageProviderModel {
  modelId: string
  requests: number
  cost: number
  tokens: TokenTotals
}

export interface UsageProvider {
  providerId: string
  requests: number
  cost: number
  tokens: TokenTotals
  lastUsedAt: number | null
  lastModelId: string | null
  models: UsageProviderModel[]
}

export interface UsageResult {
  range: UsageRange
  from: number
  to: number
  label: '官方用量'
  available: boolean
  error: string | null
  totals: { requests: number; cost: number; tokens: TokenTotals }
  providers: UsageProvider[]
}
