import { useCallback, useEffect, useState } from 'react'
import { api, formatTime, type LocalUsage } from '../api'

const RANGES: LocalUsage['range'][] = ['7d', '30d', '90d']

function fmtTokens(t: number): string {
  if (t >= 1_000_000) return `${(t / 1_000_000).toFixed(2)}M`
  if (t >= 1000) return `${(t / 1000).toFixed(1)}K`
  return String(t)
}

export function UsagePage({ tick }: { tick: number }) {
  const [range, setRange] = useState<LocalUsage['range']>('7d')
  const [data, setData] = useState<LocalUsage | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setData(await api<LocalUsage>(`/api/usage?range=${range}`))
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [range])

  useEffect(() => {
    void load()
  }, [load, tick])

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>用量</h2>
          <p className="muted">
            <span className="badge">官方用量</span> 来自 OpenCode Console Usage Export API（GET /api/v2/usage/export），按 provider / model 聚合每日用量；不是剩余额度，不触发额度告警。
          </p>
        </div>
        <div className="segmented">
          {RANGES.map((r) => (
            <button key={r} className={r === range ? 'active' : ''} onClick={() => setRange(r)}>
              {r === '7d' ? '近 7 天' : r === '30d' ? '近 30 天' : '近 90 天'}
            </button>
          ))}
        </div>
      </div>
      {error && <div className="error-banner">{error}</div>}
      {!data ? (
        <div className="panel muted">加载中…</div>
      ) : (
        <>
          <div className="stat-row">
            <div className="stat">
              <div className="stat-label">请求数</div>
              <div className="stat-value">{data.totals.requests}</div>
            </div>
            <div className="stat">
              <div className="stat-label">Tokens 总量</div>
              <div className="stat-value">{fmtTokens(data.totals.tokens.total)}</div>
            </div>
            <div className="stat">
              <div className="stat-label">Cost</div>
              <div className="stat-value">${data.totals.cost.toFixed(4)}</div>
            </div>
            <div className="stat">
              <div className="stat-label">时间范围</div>
              <div className="stat-value small">
                {formatTime(data.from)} ~ {formatTime(data.to)}
              </div>
            </div>
          </div>
          {!data.available && <div className="error-banner">本地统计不可用：{data.error ?? '未知原因'}</div>}
          <div className="panel table-wrap">
            {data.providers.length === 0 ? (
              <div className="muted">
                {data.available ? '该时间段内没有官方用量数据。' : '无法读取官方用量数据。'}
              </div>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Provider</th>
                    <th>请求数</th>
                    <th>Input</th>
                    <th>Output</th>
                    <th>Reasoning</th>
                    <th>Cache Read</th>
                    <th>Cache Write</th>
                    <th>Cost</th>
                    <th>最近活跃模型</th>
                  </tr>
                </thead>
                <tbody>
                  {data.providers.map((p) => (
                    <tr key={p.providerId}>
                      <td>
                        <code>{p.providerId}</code>
                      </td>
                      <td>{p.requests}</td>
                      <td>{fmtTokens(p.tokens.input)}</td>
                      <td>{fmtTokens(p.tokens.output)}</td>
                      <td>{fmtTokens(p.tokens.reasoning)}</td>
                      <td>{fmtTokens(p.tokens.cacheRead)}</td>
                      <td>{fmtTokens(p.tokens.cacheWrite)}</td>
                      <td>${p.cost.toFixed(4)}</td>
                      <td>
                        {p.lastModelId ?? '—'} {p.lastUsedAt ? <span className="muted">（{formatTime(p.lastUsedAt)}）</span> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <p className="muted small-note">来源：OpenCode Console REST API（只读 API key，Usage › Read）· 同一工作区多把 key 自动去重 · 仅展示官方导出的每日汇总。</p>
        </>
      )}
    </div>
  )
}
