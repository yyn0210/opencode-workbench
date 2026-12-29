import { useCallback, useEffect, useState } from 'react'
import { api, authStatus, formatTime, updateAccount, writeApi, type AuthStatus, type HealthResponse, type WorkbenchSettings } from '../api'

export function SettingsPage({ tick }: { tick: number }) {
  const [settings, setSettings] = useState<WorkbenchSettings | null>(null)
  const [health, setHealth] = useState<HealthResponse | null>(null)
  const [authInfo, setAuthInfo] = useState<AuthStatus | null>(null)
  const [intervalSec, setIntervalSec] = useState('45')
  const [notifyEnabled, setNotifyEnabled] = useState(true)
  const [debugRawSnapshots, setDebugRawSnapshots] = useState(false)
  const [currentPassword, setCurrentPassword] = useState('')
  const [newUsername, setNewUsername] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmNewPassword, setConfirmNewPassword] = useState('')
  const [accountError, setAccountError] = useState<string | null>(null)
  const [accountSaved, setAccountSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  const load = useCallback(async () => {
    try {
      const [s, h, a] = await Promise.all([
        api<WorkbenchSettings>('/api/settings'),
        api<HealthResponse>('/api/health'),
        authStatus(),
      ])
      setSettings(s)
      setHealth(h)
      setAuthInfo(a)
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

  const saveAccount = async () => {
    setAccountError(null)
    setAccountSaved(false)
    try {
      if (!currentPassword) throw new Error('请输入当前密码')
      const username = newUsername.trim()
      if (!username && !newPassword) throw new Error('请填写新用户名或新密码')
      if (newPassword && newPassword.length < 8) throw new Error('新密码至少需要 8 个字符')
      if (newPassword && newPassword !== confirmNewPassword) throw new Error('两次输入的新密码不一致')
      const payload: { currentPassword: string; username?: string; newPassword?: string } = { currentPassword }
      if (username && username !== authInfo?.username) payload.username = username
      if (newPassword) payload.newPassword = newPassword
      if (!payload.username && !payload.newPassword) throw new Error('用户名和密码均未变化')
      const res = await updateAccount(payload)
      setAuthInfo((prev) => ({
        ...(prev ?? { requiresSetup: false, authenticated: true }),
        username: res.user.username,
        authenticated: true,
      }))
      window.dispatchEvent(new CustomEvent('ocw:user-updated', { detail: { username: res.user.username } }))
      setCurrentPassword('')
      setNewUsername('')
      setNewPassword('')
      setConfirmNewPassword('')
      setAccountSaved(true)
      window.setTimeout(() => setAccountSaved(false), 2000)
    } catch (e) {
      setAccountError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>设置</h2>
          <p className="muted">全局设置与运行状态。所有数据仅存本机；opencode 信息全部通过 Console REST API 获取。</p>
        </div>
      </div>
      {error && <div className="error-banner">{error}</div>}

      <div className="page-head sub">
        <h3>登录账号</h3>
      </div>
      {accountError && <div className="error-banner">{accountError}</div>}
      <div className="panel form-grid">
        <label>
          当前用户名
          <input value={authInfo?.username ?? '—'} readOnly disabled />
        </label>
        <label>
          当前密码（验证身份）
          <input
            type="password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            autoComplete="current-password"
          />
        </label>
        <label>
          新用户名（可选）
          <input
            value={newUsername}
            onChange={(e) => setNewUsername(e.target.value)}
            placeholder={authInfo?.username ?? ''}
            autoComplete="username"
            maxLength={64}
          />
        </label>
        <label>
          新密码（可选）
          <input
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="至少 8 个字符"
            autoComplete="new-password"
          />
        </label>
        <label>
          确认新密码
          <input
            type="password"
            value={confirmNewPassword}
            onChange={(e) => setConfirmNewPassword(e.target.value)}
            autoComplete="new-password"
          />
        </label>
        <div className="form-actions">
          <button className="primary" onClick={() => void saveAccount()}>
            保存账号修改
          </button>
          {accountSaved && <span className="muted">已保存</span>}
        </div>
        <p className="muted small-note" style={{ gridColumn: '1 / -1' }}>
          修改用户名或密码需验证当前密码；修改密码后其他已登录会话会失效，当前会话保持登录。
        </p>
      </div>

      <div className="panel form-grid">
        <label>
          轮询间隔（秒）
          <input type="number" min={5} max={600} value={intervalSec} onChange={(e) => setIntervalSec(e.target.value)} />
        </label>
        <label className="checkbox">
          <input type="checkbox" checked={notifyEnabled} onChange={(e) => setNotifyEnabled(e.target.checked)} />{' '}
          启用告警通知（站内 + 外部渠道）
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
        <p className="muted small-note" style={{ gridColumn: '1 / -1' }}>
          关闭后不再向外部通知渠道发送告警（邮件的 SMTP 配置、企业微信 webhook 与“用于告警”选择请前往{' '}
          <a href="/notifications">通知渠道</a> 页面管理）。
        </p>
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
              <span>数据源</span>
              <strong>OpenCode Console REST API（只读 API key）</strong>
            </div>
            <div className="kv">
              <span>账号</span>
              <span>
                已配置 {health.accounts.total} 个 · 已识别工作区 {health.accounts.withWorkspace} 个
              </span>
            </div>
            <div className="kv">
              <span>轮询器</span>
              <span>
                {health.poller.running ? '运行中' : '未启动'} · 间隔 {Math.round(health.poller.intervalMs / 1000)} 秒 · 上次{' '}
                {health.poller.lastPollAt ? formatTime(health.poller.lastPollAt) : '—'}
              </span>
            </div>
            <div className="kv">
              <span>通知渠道</span>
              <span>
                {health.channels?.total ?? 0} 个 · 启用 {health.channels?.enabled ?? 0} 个 · 用于告警{' '}
                {health.channels?.selected ?? 0} 个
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
            安全说明：默认监听 0.0.0.0，支持远程访问（可用 <code>--host 127.0.0.1</code> 或 <code>OCW_HOST=127.0.0.1</code>{' '}
            限制为仅本机）；无遥测。登录凭据保存在数据目录的 auth.json（0600，scrypt 哈希）。API key 保存在本机数据目录的
            accounts.json（POSIX 权限 0600；也可仅通过环境变量 OCW_CONSOLE_API_KEY / OCW_CONSOLE_API_KEYS
            提供而不落盘），不会写入 workbench.db、不会出现在接口响应、SSE 或日志中。请保护数据目录权限。
          </p>
        </>
      )}
    </div>
  )
}
