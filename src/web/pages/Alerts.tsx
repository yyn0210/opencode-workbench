import { useCallback, useEffect, useState } from 'react'
import { api, formatTime, writeApi, type AlertEventItem, type AlertRule, type NotificationDeliveryItem } from '../api'

interface EditableRule {
  id?: number
  credentialId: string | null
  meterKey: string
  threshold: number
  severity: 'warning' | 'critical'
  enabled: boolean
}

function toEditable(rule: AlertRule): EditableRule {
  return {
    id: rule.id,
    credentialId: rule.credentialId,
    meterKey: rule.meterKey,
    threshold: rule.threshold,
    severity: rule.severity,
    enabled: rule.enabled,
  }
}

export function AlertsPage({ tick }: { tick: number }) {
  const [rules, setRules] = useState<EditableRule[]>([])
  const [events, setEvents] = useState<AlertEventItem[]>([])
  const [deliveries, setDeliveries] = useState<NotificationDeliveryItem[]>([])
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  const load = useCallback(async () => {
    try {
      const [r, e, d] = await Promise.all([
        api<{ items: AlertRule[] }>('/api/alerts/rules'),
        api<{ items: AlertEventItem[] }>('/api/alerts/events?limit=50'),
        api<{ items: NotificationDeliveryItem[] }>('/api/notification-deliveries?limit=200'),
      ])
      setRules(r.items.map(toEditable))
      setEvents(e.items)
      setDeliveries(d.items)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load, tick])

  const deliveriesByEvent = new Map<number, NotificationDeliveryItem[]>()
  for (const delivery of deliveries) {
    if (delivery.kind !== 'alert' || delivery.eventId === null) continue
    const list = deliveriesByEvent.get(delivery.eventId) ?? []
    list.push(delivery)
    deliveriesByEvent.set(delivery.eventId, list)
  }

  const updateRule = (index: number, patch: Partial<EditableRule>) => {
    setRules((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)))
    setSaved(false)
  }

  const addRule = () => {
    setRules((prev) => [...prev, { credentialId: null, meterKey: '*', threshold: 90, severity: 'warning', enabled: true }])
    setSaved(false)
  }

  const removeRule = (index: number) => {
    setRules((prev) => prev.filter((_, i) => i !== index))
    setSaved(false)
  }

  const save = async () => {
    setError(null)
    try {
      const payload = {
        rules: rules.map((r) => ({
          ...(r.id !== undefined ? { id: r.id } : {}),
          credentialId: r.credentialId,
          meterKey: r.meterKey,
          threshold: Number(r.threshold),
          severity: r.severity,
          enabled: r.enabled,
        })),
      }
      const res = await writeApi<{ items: AlertRule[] }>('/api/alerts/rules', 'PUT', payload)
      setRules(res.items.map(toEditable))
      setSaved(true)
      window.setTimeout(() => setSaved(false), 1500)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const refreshEvents = async () => {
    try {
      setEvents((await api<{ items: AlertEventItem[] }>('/api/alerts/events?limit=50')).items)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>告警</h2>
          <p className="muted">默认 80% 预警 / 95% 严重；`limited` 视为耗尽按最高级触发。`meterKey=*` 匹配所有 meter。</p>
        </div>
        <button onClick={addRule}>新增规则</button>
      </div>
      {error && <div className="error-banner">{error}</div>}
      <div className="panel table-wrap">
        <table>
          <thead>
            <tr>
              <th>启用</th>
              <th>meterKey</th>
              <th>阈值 (%)</th>
              <th>级别</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {rules.map((r, i) => (
              <tr key={r.id ?? `new-${i}`}>
                <td>
                  <input type="checkbox" checked={r.enabled} onChange={(e) => updateRule(i, { enabled: e.target.checked })} />
                </td>
                <td>
                  <input value={r.meterKey} onChange={(e) => updateRule(i, { meterKey: e.target.value })} placeholder="* 或 rolling_5h 等" />
                </td>
                <td>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={r.threshold}
                    onChange={(e) => updateRule(i, { threshold: Number(e.target.value) })}
                  />
                </td>
                <td>
                  <select value={r.severity} onChange={(e) => updateRule(i, { severity: e.target.value as 'warning' | 'critical' })}>
                    <option value="warning">warning（预警）</option>
                    <option value="critical">critical（严重）</option>
                  </select>
                </td>
                <td>
                  <button className="danger" onClick={() => removeRule(i)}>
                    删除
                  </button>
                </td>
              </tr>
            ))}
            {rules.length === 0 && (
              <tr>
                <td colSpan={5} className="muted">
                  暂无规则（默认规则应已加载）。
                </td>
              </tr>
            )}
          </tbody>
        </table>
        <div className="form-actions">
          <button className="primary" onClick={() => void save()}>
            保存规则
          </button>
          {saved && <span className="muted">已保存</span>}
        </div>
      </div>

      <div className="page-head sub">
        <h3>告警事件</h3>
        <button onClick={() => void refreshEvents()}>刷新事件</button>
      </div>
      <div className="panel table-wrap">
        {events.length === 0 ? (
          <div className="muted">暂无告警事件。</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>时间</th>
                <th>账号</th>
                <th>meter</th>
                <th>级别</th>
                <th>阈值</th>
                <th>触发值</th>
                <th>来源</th>
                <th>重置时间</th>
                <th>通知</th>
              </tr>
            </thead>
            <tbody>
              {events.map((ev) => (
                <tr key={ev.id}>
                  <td>{formatTime(ev.triggeredAt)}</td>
                  <td>
                    {ev.label ?? ev.credentialId}
                    {ev.integrationId ? <span className="muted"> · {ev.integrationId}</span> : null}
                  </td>
                  <td>
                    <code>{ev.meterKey}</code>
                  </td>
                  <td>
                    <span className={`status severity-${ev.severity ?? 'warning'}`}>{ev.severity ?? 'warning'}</span>
                  </td>
                  <td>{ev.threshold ?? '—'}%</td>
                  <td>{Math.round(ev.value)}%</td>
                  <td>{ev.source === 'official' ? '官方' : ev.source}</td>
                  <td>{ev.resetAt ? formatTime(ev.resetAt) : '—'}</td>
                  <td>
                    {(() => {
                      const list = deliveriesByEvent.get(ev.id) ?? []
                      if (list.length === 0) return <span className="muted">未发送</span>
                      return (
                        <span className="delivery-list">
                          {list.map((delivery) => (
                            <span
                              key={delivery.id}
                              className={`status ${delivery.status === 'sent' ? 'status-healthy' : 'status-exhausted'}`}
                              title={delivery.error ?? undefined}
                            >
                              {delivery.channelName}：{delivery.status === 'sent' ? '成功' : '失败'}
                            </span>
                          ))}
                        </span>
                      )
                    })()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
