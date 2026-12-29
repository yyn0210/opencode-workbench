import { useCallback, useEffect, useState } from 'react'
import { api, formatTime, writeApi, type HealthResponse, type WorkbenchSettings } from '../api'

export function SettingsPage({ tick }: { tick: number }) {
  const [settings, setSettings] = useState<WorkbenchSettings | null>(null)
  const [health, setHealth] = useState<HealthResponse | null>(null)
  const [intervalSec, setIntervalSec] = useState('45')
  const [notifyEnabled, setNotifyEnabled] = useState(true)
  const [debugRawSnapshots, setDebugRawSnapshots] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  const load = useCallback(async () => {
    try {
      const [s, h] = await Promise.all([api<WorkbenchSettings>('/api/settings'), api<HealthResponse>('/api/health')])
      setSettings(s)
      setHealth(h)
      setIntervalSec(String(Math.round(s.pollIntervalMs / 1000)))
      setNotifyEnabled(s.notifyEnabled)
      setDebugRawSnapshots(s.debugRawSnapshots)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load, tick])

  const save = async () => {
    setError(null)
    try {
      const seconds = Number(intervalSec)
      if (!Number.isFinite(seconds) || seconds < 5 || seconds > 600) {
        throw new Error('轮询间隔需在 5–600 秒之间')
      }
      const res = await writeApi<WorkbenchSettings>('/api/settings', 'PUT', {
        pollIntervalMs: Math.round(seconds * 1000),
        notifyEnabled,
        debugRawSnapshots,
      })
      setSettings(res)
      setSaved(true)
      window.setTimeout(() => setSaved(false), 1500)
      setHealth(await api<HealthResponse>('/api/health'))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>设置</h2>
          <p className="muted">全局设置与运行状态。所有数据仅存本机。</p>
        </div>
      </div>
      {error && <div className="error-banner">{error}</div>}
      <div className="panel form-grid">
        <label>
          轮询间隔（秒）
          <input type="number" min={5} max={600} value={intervalSec} onChange={(e) => setIntervalSec(e.target.value)} />
        </label>
        <label className="checkbox">
          <input type="checkbox" checked={notifyEnabled} onChange={(e) => setNotifyEnabled(e.target.checked)} /> 启用站内通知
        </label>
        <label className="checkbox">
          <input type="checkbox" checked={debugRawSnapshots} onChange={(e) => setDebugRawSnapshots(e.target.checked)} /> 保存脱敏原始响应（调试）
        </label>
        <div className="form-actions">
          <button className="primary" onClick={() => void save()}>
            保存设置
          </button>
          {saved && <span className="muted">已保存</span>}
          {settings && <span className="muted">当前生效：{Math.round(settings.pollIntervalMs / 1000)} 秒</span>}
        </div>
      </div>

      <div className="page-head sub">
        <h3>运行状态</h3>
      </div>
      {!health ? (
        <div className="panel muted">加载中…</div>
      ) : (
        <>
          <div className="panel">
            <div className="kv">
              <span>opencode 连接</span>
              <strong className={health.opencode.connected ? 'text-ok' : 'text-critical'}>
                {health.opencode.connected ? '已连接' : '未连接'}
              </strong>
            </div>
            <div className="kv">
              <span>地址</span>
              <span>{health.opencode.baseUrl ?? '—'}</span>
            </div>
            <div className="kv">
              <span>版本</span>
              <span>{health.opencode.version ?? '—'}</span>
            </div>
            {health.opencode.error && (
              <div className="kv">
                <span>错误</span>
                <span className="text-critical">{health.opencode.error}</span>
              </div>
            )}
            <div className="kv">
              <span>轮询器</span>
              <span>
                {health.poller.running ? '运行中' : '未启动'} · 间隔 {Math.round(health.poller.intervalMs / 1000)} 秒 · 上次{' '}
                {health.poller.lastPollAt ? formatTime(health.poller.lastPollAt) : '—'}
              </span>
            </div>
          </div>
          <div className="panel table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Adapter</th>
                  <th>最近成功</th>
                  <th>连续失败</th>
                  <th>最近错误</th>
                </tr>
              </thead>
              <tbody>
                {health.adapters.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="muted">
                      尚无轮询记录。
                    </td>
                  </tr>
                ) : (
                  health.adapters.map((a) => (
                    <tr key={a.adapterId}>
                      <td>
                        <code>{a.adapterId}</code>
                      </td>
                      <td>{a.lastSuccessAt ? formatTime(a.lastSuccessAt) : '—'}</td>
                      <td>{a.consecutiveFailures}</td>
                      <td className={a.lastError ? 'text-critical' : 'muted'}>{a.lastError ?? '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <p className="muted small-note">
            隐私：仅监听 127.0.0.1，无遥测；密钥不写入 workbench.db、不返回前端、不写入日志。注意 opencode 自身 SQLite 以明文 JSON 保存凭证，请保护本机文件权限。
          </p>
        </>
      )}
    </div>
  )
}
