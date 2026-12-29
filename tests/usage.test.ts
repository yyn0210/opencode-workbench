import { describe, expect, it } from 'vitest'
import { aggregateUsageRows, emptyUsageResult, normalizeUsageRange, parseCsv, parseUsageCsv } from '../src/console/usage'
import { usageCsv } from './helpers'

describe('console usage CSV parsing & aggregation', () => {
  it('parses quoted CSV fields and CRLF rows', () => {
    const rows = parseCsv('a,b,c\r\n1,"x,y","he said ""hi"""\r\n\r\n2,3,4\r\n')
    expect(rows).toEqual([
      ['a', 'b', 'c'],
      ['1', 'x,y', 'he said "hi"'],
      ['2', '3', '4'],
    ])
  })

  it('parses usage export rows and tolerates a BOM', () => {
    const csv =
      '\uFEFF' +
      usageCsv([
        ['2026-12-29', 'member', 'acc_1', 'one@example.com', 'opencode-go', 'model-a', '10', '1000', '200', '500', '10', '0', '100000000', '0.50'],
        ['2026-12-28', 'member', 'acc_1', 'one@example.com', 'opencode', 'model-b', '2', '300', '50', '0', '0', '0', '20000000', '0.20'],
      ])
    const rows = parseUsageCsv(csv)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      day: '2026-12-29',
      provider: 'opencode-go',
      model: 'model-a',
      requests: 10,
      inputTokens: 1000,
      outputTokens: 200,
      cacheReadTokens: 500,
      cacheWriteTokens: 10,
      costUsd: 0.5,
    })
    expect(rows[1].provider).toBe('opencode')
  })

  it('throws when required CSV columns are missing', () => {
    expect(() => parseUsageCsv('day,provider\r\n2026-12-29,opencode\r\n')).toThrow(/缺少列/)
  })

  it('aggregates by provider and model with totals, last model and cost', () => {
    const rows = parseUsageCsv(
      usageCsv([
        ['2026-12-29', 'member', 'acc_1', 'one@example.com', 'opencode-go', 'model-a', '10', '1000', '200', '500', '10', '0', '100000000', '0.50'],
        ['2026-12-28', 'member', 'acc_1', 'one@example.com', 'opencode-go', 'model-a', '5', '500', '100', '100', '0', '0', '50000000', '0.25'],
        ['2026-12-28', 'member', 'acc_1', 'one@example.com', 'opencode', 'model-b', '2', '300', '50', '0', '0', '0', '20000000', '0.20'],
      ]),
    )
    const result = aggregateUsageRows(rows, '7d', 2_000_000_000_000)
    expect(result).toMatchObject({ range: '7d', label: '官方用量', available: true, error: null })
    expect(result.totals.requests).toBe(17)
    expect(result.totals.cost).toBeCloseTo(0.95, 6)
    expect(result.totals.tokens).toEqual({ input: 1800, output: 350, reasoning: 0, cacheRead: 600, cacheWrite: 10, total: 2760 })
    const go = result.providers.find((p) => p.providerId === 'opencode-go')
    expect(go).toMatchObject({ requests: 15, lastModelId: 'model-a' })
    expect(go?.lastUsedAt).toBe(Date.parse('2026-12-29T00:00:00.000Z'))
    expect(go?.cost).toBeCloseTo(0.75, 6)
    expect(go?.models.map((m) => m.modelId)).toEqual(['model-a'])
    const consoleP = result.providers.find((p) => p.providerId === 'opencode')
    expect(consoleP).toMatchObject({ requests: 2, lastModelId: 'model-b' })
  })

  it('returns empty available result for no rows and validates ranges', () => {
    const result = emptyUsageResult('30d', 2_000_000_000_000)
    expect(result).toMatchObject({ range: '30d', label: '官方用量', available: true, providers: [] })
    expect(result.totals.requests).toBe(0)
    expect(result.from).toBe(2_000_000_000_000 - 30 * 86400000)
    expect(normalizeUsageRange('7d')).toBe('7d')
    expect(normalizeUsageRange('30d')).toBe('30d')
    expect(normalizeUsageRange('90d')).toBe('90d')
    expect(normalizeUsageRange('24h')).toBeNull()
    expect(normalizeUsageRange('1y')).toBeNull()
  })
})
