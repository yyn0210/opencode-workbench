import { useState, type FormEvent } from 'react'
import { login, setupAdmin, type AuthStatus, type AuthUser } from './api'

export function AuthScreen({
  status,
  onAuthenticated,
}: {
  status: AuthStatus
  onAuthenticated: (user: AuthUser) => void
}) {
  const setup = status.requiresSetup
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [remember, setRemember] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    const trimmedUsername = username.trim()
    if (setup) {
      if (!trimmedUsername) {
        setError('请输入用户名')
        return
      }
      if (trimmedUsername.length > 64) {
        setError('用户名不能超过 64 个字符')
        return
      }
      if (password.length < 8) {
        setError('密码至少需要 8 个字符')
        return
      }
      if (password !== confirmPassword) {
        setError('两次输入的密码不一致')
        return
      }
    } else if (!trimmedUsername || !password) {
      setError('请输入用户名和密码')
      return
    }
    setSubmitting(true)
    try {
      const result = setup ? await setupAdmin(trimmedUsername, password) : await login(trimmedUsername, password, remember)
      onAuthenticated(result.user)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="auth-shell">
      <div className="auth-card">
        <div className="brand auth-brand">
          <span className="brand-mark">OC</span>
          <div>
            <div className="brand-name">OpenCode</div>
            <div className="brand-sub">Workbench</div>
          </div>
        </div>
        <h1>{setup ? '创建管理员' : '登录 OpenCode Workbench'}</h1>
        {setup ? (
          <p className="muted small-note">
            首次访问请创建管理员用户名和密码，用于保护工作台；创建完成后此页面将关闭，之后只允许登录。
          </p>
        ) : (
          <p className="muted small-note">请输入管理员用户名和密码登录工作台。</p>
        )}
        {error && <div className="error-banner">{error}</div>}
        <form className="auth-form" onSubmit={(e) => void submit(e)}>
          <label>
            用户名
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              autoFocus
              maxLength={64}
            />
          </label>
          <label>
            密码
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={setup ? 'new-password' : 'current-password'}
            />
          </label>
          {setup && (
            <label>
              确认密码
              <input
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
              />
            </label>
          )}
          {!setup && (
            <label className="checkbox auth-checkbox">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> 记住我（30 天）
            </label>
          )}
          <button className="primary auth-submit" type="submit" disabled={submitting}>
            {submitting ? '请稍候…' : setup ? '创建管理员并进入' : '登录'}
          </button>
        </form>
        {!setup && (
          <p className="muted small-note">
            忘记密码？在服务器上运行 <code>ocw reset-auth</code> 后重启服务，即可重新创建管理员。
          </p>
        )}
      </div>
    </div>
  )
}
