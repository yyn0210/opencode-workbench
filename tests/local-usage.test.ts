import { describe, expect, it } from 'vitest'
import { aggregateLocalUsage, normalizeUsageRange } from '../src/opencode/local-usage'
import { seedOpencodeDb, tempDir, makeAssistantMessage } from './helpers'

describe('local usage aggregation', () => {
  const now = 2_000_000_000_000
  const hour = 3600_000
  const day = 24 * hour

  function seed() {
    const dir = tempDir()
    const dbPath = `${dir}/opencode.db`
    seedOpencodeDb(dbPath, {
      messages: [
        {
          id: 'm1',
          time: now - hour,
          data: makeAssistantMessage({ providerID: 'opencode-go', modelID: 'model-a', cost: 0.1, input: 10, output: 5, reasoning: 2, cacheRead: 3, cacheWrite: 1 }),
        },
        {
          id: 'm2',
          time: now - 2 * day,
          data: makeAssistantMessage({ providerID: 'opencode-go', modelID: 'model-b', cost: 0.2, input: 20, output: 10 }),
        },
        {
          id: 'm3',
          time: now - 10 * day,
          data: makeAssistantMessage({ providerID: 'deepseek', modelID: 'ds-model', cost: 0.3, input: 7, output: 3 }),
        },
        {
          id: 'm4',
          time: now - 40 * day,
          data: makeAssistantMessage({ providerID: 'opencode-go', modelID: 'too-old', cost: 99, input: 1000, output: 1000 }),
        },
        {
          id: 'm5',
          time: now - hour,
          data: { role: 'user', text: 'hello' },
        },
      ],
    })
    return dbPath
  }

  it('aggregates only messages in range, only assistant messages, and never touches part table', () => {
    const dbPath = seed()
    const r24 = aggregateLocalUsage(dbPath, '24h', now)
    expect(r24.available).toBe(true)
    expect(r24.label).toBe('本地统计')
    expect(r24.range).toBe('24h')
    expect(r24.totals.requests).toBe(1)
    expect(r24.providers).toHaveLength(1)
    const p = r24.providers[0]
    expect(p.providerId).toBe('opencode-go')
    expect(p.requests).toBe(1)
    expect(p.cost).toBeCloseTo(0.1, 6)
    expect(p.lastModelId).toBe('model-a')
    expect(p.tokens).toEqual({ input: 10, output: 5, reasoning: 2, cacheRead: 3, cacheWrite: 1, total: 21 })
    expect(p.models[0]).toMatchObject({ modelId: 'model-a', requests: 1 })

    const r7 = aggregateLocalUsage(dbPath, '7d', now)
    expect(r7.totals.requests).toBe(2)
    expect(r7.providers[0].requests).toBe(2)
    expect(r7.providers[0].cost).toBeCloseTo(0.3, 6)
    expect(r7.providers[0].lastModelId).toBe('model-a')
    expect(r7.providers[0].models.map((m) => m.modelId).sort()).toEqual(['model-a', 'model-b'])
    expect(r7.providers[0].tokens.total).toBe(21 + 30)

    const r30 = aggregateLocalUsage(dbPath, '30d', now)
    expect(r30.totals.requests).toBe(3)
    const ds = r30.providers.find((x) => x.providerId === 'deepseek')
    expect(ds).toMatchObject({ requests: 1, lastModelId: 'ds-model' })
  })

  it('returns an empty available result for empty database', () => {
    const dir = tempDir()
    const dbPath = `${dir}/opencode.db`
    seedOpencodeDb(dbPath, {})
    const result = aggregateLocalUsage(dbPath, '7d', now)
    expect(result.available).toBe(true)
    expect(result.providers).toEqual([])
    expect(result.totals.requests).toBe(0)
    expect(result.totals.tokens.total).toBe(0)
  })

  it('returns available=false with a readable error when the database is missing', () => {
    const dir = tempDir()
    const result = aggregateLocalUsage(`${dir}/missing.db`, '7d', now)
    expect(result.available).toBe(false)
    expect(result.providers).toEqual([])
    expect(result.error).toBeTruthy()
    expect(result.label).toBe('本地统计')
  })

  it('normalizes range values', () => {
    expect(normalizeUsageRange('24h')).toBe('24h')
    expect(normalizeUsageRange('7d')).toBe('7d')
    expect(normalizeUsageRange('30d')).toBe('30d')
    expect(normalizeUsageRange('1y')).toBeNull()
    expect(normalizeUsageRange(undefined)).toBeNull()
  })
})
