import { useCallback, useEffect, useState } from 'react'
import { api, formatAgo, formatCountdown, formatMoney, formatTime, postJson, sourceLabel, statusLabel, writeApi } from '../api'
import type { QuotaItem, QuotasResponse } from '../api'

function worstPercent(item: QuotaItem): number {
  const meters = item.snapshot?.meters ?? []
  if (meters.length === 0) return Number.POSITIVE_INFINITY
  return Math.max(...meters.map((m) => m.percent))
}

function pickRecommendation(items: QuotaItem[]): QuotaItem | null {
  const candidates = items.filter(
    (i) =>
      i.supported &&
      i.snapshot &&
      !i.snapshot.error &&
      i.snapshot.status !== 'exhausted' &&
      i.snapshot.status !== 'unknown' &&
      i.snapshot.meters.length > 0,
  )
  if (candidates.length === 0) return null
  return [...candidates].sort((a, b) => worstPercent(a) - worstPercent(b))[0]
}

function meterClass(percent: number, limited: boolean): string {
  if (limited || percent >= 95) return 'bar critical'
  if (percent >= 80) return 'bar warning'
  return 'bar healthy'
}

export function OverviewPage({ tick }: { tick: number }) {
  const [data, setData] = useState<QuotasResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setData(await api<QuotasResponse>('/api/quotas'))
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load, tick])

  const refresh = async () => {
    setBusy(true)
    setActionError(null)
    try {
      setData(await postJson<QuotasResponse>('/api/quotas/refresh'))
      setError(null)
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const renameAccount = async (item: QuotaItem) => {
    const label = window.prompt('新的账号名称：', item.name || item.label)
    if (!label || !label.trim() || label.trim() === (item.name || item.label)) return
    setActionError(null)
    try {
      await writeApi(`/api/accounts/${encodeURIComponent(item.credentialId)}`, 'PATCH', { name: label.trim() })
      await load()
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e))
    }
  }

  const deleteAccount = async (item: QuotaItem) => {
    if (!window.confirm(`删除账号「${item.name || item.label}」？将仅移除本工具保存的 API key 配置。`)) return
    setActionError(null)
    try {
      await writeApi(`/api/accounts/${encodeURIComponent(item.credentialId)}`, 'DELETE')
      await load()
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e))
    }
  }

  if (!data && !error) return <div className="panel">加载中…</div>
  if (!data && error) {
    return (
      <div className="panel error-panel">
        加载失败：{error}
        <button onClick={() => void load()}>重试</button>
      </div>
    )
  }
  if (!data) return null
  const now = Date.now()
  const recommended = pickRecommendation(data.items)

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>总览</h2>
          <p className="muted">
            数据源：OpenCode Console REST API（只读 API key）。打开页面展示最近缓存快照；后台每{' '}
            {Math.round(data.pollIntervalMs / 1000)} 秒轮询，SSE 实时更新。
          </p>
        </div>
        <button className="primary" disabled={busy} onClick={() => void refresh()}>
          {busy ? '刷新中…' : '刷新'}
        </button>
      </div>
      {(error || actionError) && <div className="error-banner">{actionError ?? error}</div>}
      <div className="recommend panel">
        {recommended ? (
          <>
            当前推荐：<strong>{recommended.name || recommended.label}</strong>
            <span className="muted">
              {' '}
              （{recommended.snapshot?.meters.map((m) => `${m.label} ${Math.round(m.percent)}%`).join(' · ')}）
            </span>
          </>
        ) : (
          <span className="muted">当前没有可推荐的可用账号（或尚未拉取限额）。</span>
        )}
      </div>
      {data.items.length === 0 && (
        <div className="panel">
          尚未配置账号。请到 <strong>账号</strong> 页添加 OpenCode Console 只读 API key，或设置环境变量{' '}
          <code>OCW_CONSOLE_API_KEY</code>。
        </div>
      )}
      <div className="cards">
        {data.items.map((item) => {
          const snap = item.snapshot
          const meters = snap?.meters ?? []
          const who = [item.workspaceName, item.identity].filter(Boolean).join(' · ')
          return (
            <article key={item.credentialId} className={`card ${item.stale ? 'card-active' : ''}`}>
              <header className="card-head">
                <div>
                  <div className="card-title">
                    {item.name || item.label}
                    {item.source === 'env' && <span className="badge">环境变量</span>}
                    {item.credentialKind === 'service_key' && <span className="badge">服务账号</span>}
                    {item.permissions === 'read' && <span className="badge badge-readonly">只读 key</span>}
                  </div>
                  <div className="card-sub muted">
                    {who || '工作区信息未知'}
                    {item.keyPrefix ? <span> · {item.keyPrefix}…</span> : null}
                  </div>
                </div>
                {snap && <span className={`status status-${snap.status}`}>{statusLabel(snap.status)}</span>}
              </header>

              {item.lastError && !snap && <div className="error-inline">{item.lastError}</div>}
              {!item.supported && <div className="empty-hint">无限额接口</div>}
              {item.supported && !snap && <div className="empty-hint">尚未拉取</div>}
              {snap && (
                <>
                  {snap.error && <div className="error-inline">{snap.error}</div>}
                  {meters.length > 0 && (
                    <div className="meters">
                      {meters.map((m) => (
                        <div className="meter" key={m.key}>
                          <div className="meter-head">
                            <span>
                              {m.label} <span className="muted">{m.key}</span>
                            </span>
                            <span className={m.limited ? 'text-critical' : ''}>
                              {Math.round(m.percent)}%{m.limited ? '（受限）' : ''}
                            </span>
                          </div>
                          <div className="track">
                            <div
                              className={meterClass(m.percent, m.limited)}
                              style={{ width: `${Math.min(100, Math.max(0, m.percent))}%` }}
                            />
                          </div>
                          <div className="meter-foot muted">{formatCountdown(m.resetsAt)}</div>
                        </div>
                      ))}
                    </div>
                  )}
                  {(snap.budgets?.length ?? 0) === 0 && <div className="empty-hint">无预算规则</div>}
                  {(snap.budgets?.length ?? 0) > 0 && (
                    <div className="budgets">
                      {snap.budgets.map((b) => (
                        <div key={b.id} className="budget-row">
                          <span>预算 {b.id}</span>
                          <span>
                            {formatMoney(b.spent)} / {formatMoney(b.limit)}
                          </span>
                          <span className="muted">{formatCountdown(b.resetsAt)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="card-meta">
                    <span>来源：{sourceLabel(snap.source)}</span>
                    <span title={formatTime(snap.fetchedAt)}>更新于 {formatAgo(snap.fetchedAt, now)}</span>
                    {item.stale && <span className="badge badge-stale">数据可能已过期</span>}
                  </div>
                </>
              )}
              <footer className="card-actions">
                {item.source === 'env' ? (
                  <span className="muted small-note">环境变量账号（只读）</span>
                ) : (
                  <>
                    <button onClick={() => void renameAccount(item)}>改名</button>
                    <button className="danger" onClick={() => void deleteAccount(item)}>
                      删除
                    </button>
                  </>
                )}
              </footer>
            </article>
          )
        })}
      </div>
    </div>
  )
}
