import Database from 'better-sqlite3'
import type { LocalUsageProvider, LocalUsageProviderModel, LocalUsageResult, TokenTotals } from '../core/types'

const RANGE_MS: Record<LocalUsageResult['range'], number> = {
  '24h': 24 * 3600 * 1000,
  '7d': 7 * 24 * 3600 * 1000,
  '30d': 30 * 24 * 3600 * 1000,
}

function emptyTokens(): TokenTotals {
  return { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
}

function addTokens(target: TokenTotals, src: Partial<TokenTotals>): void {
  target.input += src.input ?? 0
  target.output += src.output ?? 0
  target.reasoning += src.reasoning ?? 0
  target.cacheRead += src.cacheRead ?? 0
  target.cacheWrite += src.cacheWrite ?? 0
  target.total = target.input + target.output + target.reasoning + target.cacheRead + target.cacheWrite
}

interface MessageData {
  role?: string
  providerID?: string
  modelID?: string
  cost?: number
  tokens?: {
    input?: number
    output?: number
    reasoning?: number
    total?: number
    cache?: { read?: number; write?: number }
  }
}

export function normalizeUsageRange(value: unknown): LocalUsageResult['range'] | null {
  return value === '24h' || value === '7d' || value === '30d' ? value : null
}

export function aggregateLocalUsage(
  dbPath: string,
  range: LocalUsageResult['range'],
  now: number = Date.now(),
): LocalUsageResult {
  const span = RANGE_MS[range]
  const from = now - span
  const base = {
    range,
    from,
    to: now,
    label: '本地统计' as const,
    totals: { requests: 0, cost: 0, tokens: emptyTokens() },
    providers: [] as LocalUsageProvider[],
  }
  let db: Database.Database | null = null
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true })
    const rows = db
      .prepare('SELECT data, time_created FROM message WHERE time_created >= ? ORDER BY time_created ASC')
      .all(from) as { data: string; time_created: number }[]

    const providers = new Map<
      string,
      {
        requests: number
        cost: number
        tokens: TokenTotals
        lastUsedAt: number | null
        lastModelId: string | null
        models: Map<string, LocalUsageProviderModel>
      }
    >()
    for (const row of rows) {
      let data: MessageData
      try {
        data = JSON.parse(row.data) as MessageData
      } catch {
        continue
      }
      if (data.role !== 'assistant') continue
      const providerId = typeof data.providerID === 'string' && data.providerID ? data.providerID : 'unknown'
      const modelId = typeof data.modelID === 'string' && data.modelID ? data.modelID : 'unknown'
      const tokens = data.tokens ?? {}
      const normalized: TokenTotals = {
        input: Number(tokens.input) || 0,
        output: Number(tokens.output) || 0,
        reasoning: Number(tokens.reasoning) || 0,
        cacheRead: Number(tokens.cache?.read) || 0,
        cacheWrite: Number(tokens.cache?.write) || 0,
        total: 0,
      }
      normalized.total =
        normalized.input + normalized.output + normalized.reasoning + normalized.cacheRead + normalized.cacheWrite
      const cost = typeof data.cost === 'number' && Number.isFinite(data.cost) ? data.cost : 0

      const p = providers.get(providerId) ?? {
        requests: 0,
        cost: 0,
        tokens: emptyTokens(),
        lastUsedAt: null as number | null,
        lastModelId: null as string | null,
        models: new Map<string, LocalUsageProviderModel>(),
      }
      p.requests += 1
      p.cost += cost
      addTokens(p.tokens, normalized)
      if (p.lastUsedAt === null || row.time_created >= p.lastUsedAt) {
        p.lastUsedAt = row.time_created
        p.lastModelId = modelId
      }
      const m = p.models.get(modelId) ?? { modelId, requests: 0, cost: 0, tokens: emptyTokens() }
      m.requests += 1
      m.cost += cost
      addTokens(m.tokens, normalized)
      p.models.set(modelId, m)
      providers.set(providerId, p)
    }

    const result: LocalUsageResult = {
      ...base,
      available: true,
      error: null,
      providers: [...providers.entries()]
        .map(([providerId, p]) => ({
          providerId,
          requests: p.requests,
          cost: p.cost,
          tokens: p.tokens,
          lastUsedAt: p.lastUsedAt,
          lastModelId: p.lastModelId,
          models: [...p.models.values()].sort((a, b) => b.cost - a.cost || b.requests - a.requests),
        }))
        .sort((a, b) => b.cost - a.cost || b.requests - a.requests),
    }
    for (const p of result.providers) {
      result.totals.requests += p.requests
      result.totals.cost += p.cost
      addTokens(result.totals.tokens, p.tokens)
    }
    return result
  } catch (error) {
    return {
      ...base,
      available: false,
      error: error instanceof Error ? error.message : String(error),
    }
  } finally {
    try {
      db?.close()
    } catch {
      // ignore
    }
  }
}
