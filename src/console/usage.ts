import type { TokenTotals, UsageProvider, UsageRange, UsageResult } from '../core/types'

export const USAGE_RANGE_DAYS: Record<UsageRange, number> = { '7d': 7, '30d': 30, '90d': 90 }

export function normalizeUsageRange(value: unknown): UsageRange | null {
  return value === '7d' || value === '30d' || value === '90d' ? value : null
}

export function emptyTokens(): TokenTotals {
  return { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
}

function addTokens(target: TokenTotals, src: TokenTotals): void {
  target.input += src.input
  target.output += src.output
  target.reasoning += src.reasoning
  target.cacheRead += src.cacheRead
  target.cacheWrite += src.cacheWrite
  target.total = target.input + target.output + target.reasoning + target.cacheRead + target.cacheWrite
}

export interface UsageCsvRow {
  day: string
  provider: string
  model: string
  requests: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number
}

/** Minimal RFC 4180 CSV parser supporting quoted fields, CRLF and LF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\n') {
      row.push(field)
      field = ''
      if (row.length > 1 || row[0] !== '') rows.push(row)
      row = []
    } else if (ch === '\r') {
      // ignore; \n handles the row break
    } else {
      field += ch
    }
  }
  row.push(field)
  if (row.length > 1 || row[0] !== '') rows.push(row)
  return rows
}

export function parseUsageCsv(text: string): UsageCsvRow[] {
  const table = parseCsv(text)
  if (table.length === 0) return []
  const header = table[0].map((h, i) => (i === 0 ? h.replace(/^﻿/, '') : h).trim())
  const col = (name: string): number => {
    const idx = header.indexOf(name)
    if (idx < 0) throw new Error(`用量 CSV 缺少列：${name}`)
    return idx
  }
  const cDay = col('day')
  const cProvider = col('provider')
  const cModel = col('model')
  const cRequests = col('requests')
  const cInput = col('input_tokens')
  const cOutput = col('output_tokens')
  const cCacheRead = col('cache_read_tokens')
  const cCacheWrite5m = col('cache_write_5m_tokens')
  const cCacheWrite1h = header.includes('cache_write_1h_tokens') ? col('cache_write_1h_tokens') : -1
  const cCostUsd = header.includes('cost_usd') ? col('cost_usd') : -1
  const cCostMicro = header.includes('cost_micro_cents') ? col('cost_micro_cents') : -1
  const rows: UsageCsvRow[] = []
  for (let r = 1; r < table.length; r += 1) {
    const cells = table[r]
    if (cells.length < 3 || !cells[cDay]) continue
    const num = (i: number): number => {
      if (i < 0 || i >= cells.length) return 0
      const n = Number(cells[i])
      return Number.isFinite(n) ? n : 0
    }
    let costUsd = cCostUsd >= 0 ? num(cCostUsd) : 0
    if (!costUsd && cCostMicro >= 0) costUsd = num(cCostMicro) / 100_000_000
    rows.push({
      day: cells[cDay].trim(),
      provider: (cells[cProvider] ?? '').trim() || 'unknown',
      model: (cells[cModel] ?? '').trim() || 'unknown',
      requests: num(cRequests),
      inputTokens: num(cInput),
      outputTokens: num(cOutput),
      cacheReadTokens: num(cCacheRead),
      cacheWriteTokens: num(cCacheWrite5m) + (cCacheWrite1h >= 0 ? num(cCacheWrite1h) : 0),
      costUsd,
    })
  }
  return rows
}

export function emptyUsageResult(range: UsageRange, now: number = Date.now()): UsageResult {
  const from = now - USAGE_RANGE_DAYS[range] * 86400000
  return {
    range,
    from,
    to: now,
    label: '官方用量',
    available: true,
    error: null,
    totals: { requests: 0, cost: 0, tokens: emptyTokens() },
    providers: [],
  }
}

export function aggregateUsageRows(rows: UsageCsvRow[], range: UsageRange, now: number = Date.now()): UsageResult {
  const providers = new Map<
    string,
    {
      requests: number
      cost: number
      tokens: TokenTotals
      lastDay: string | null
      lastModelId: string | null
      models: Map<string, { modelId: string; requests: number; cost: number; tokens: TokenTotals; lastDay: string }>
    }
  >()
  for (const row of rows) {
    const tokens: TokenTotals = {
      input: row.inputTokens,
      output: row.outputTokens,
      reasoning: 0,
      cacheRead: row.cacheReadTokens,
      cacheWrite: row.cacheWriteTokens,
      total: 0,
    }
    tokens.total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite
    const p = providers.get(row.provider) ?? {
      requests: 0,
      cost: 0,
      tokens: emptyTokens(),
      lastDay: null,
      lastModelId: null,
      models: new Map(),
    }
    p.requests += row.requests
    p.cost += row.costUsd
    addTokens(p.tokens, tokens)
    if (p.lastDay === null || row.day >= p.lastDay) {
      p.lastDay = row.day
      p.lastModelId = row.model
    }
    const m = p.models.get(row.model) ?? { modelId: row.model, requests: 0, cost: 0, tokens: emptyTokens(), lastDay: row.day }
    m.requests += row.requests
    m.cost += row.costUsd
    addTokens(m.tokens, tokens)
    if (row.day >= m.lastDay) m.lastDay = row.day
    p.models.set(row.model, m)
    providers.set(row.provider, p)
  }

  const result = emptyUsageResult(range, now)
  for (const [providerId, p] of providers) {
    const models = [...p.models.values()]
      .sort((a, b) => b.cost - a.cost || b.requests - a.requests)
      .map((m) => ({
        modelId: m.modelId,
        requests: m.requests,
        cost: m.cost,
        tokens: m.tokens,
      }))
    const provider: UsageProvider = {
      providerId,
      requests: p.requests,
      cost: p.cost,
      tokens: p.tokens,
      lastUsedAt: p.lastDay ? Date.parse(`${p.lastDay}T00:00:00.000Z`) : null,
      lastModelId: p.lastModelId,
      models,
    }
    result.providers.push(provider)
    result.totals.requests += provider.requests
    result.totals.cost += provider.cost
    addTokens(result.totals.tokens, provider.tokens)
  }
  result.providers.sort((a, b) => b.cost - a.cost || b.requests - a.requests)
  return result
}
