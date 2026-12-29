import { useCallback, useEffect, useState } from 'react'
import { api, formatTime, postJson, writeApi, type AccountItem } from '../api'

export function AccountsPage({ tick }: { tick: number }) {
  const [items, setItems] = useState<AccountItem[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await api<{ items: AccountItem[] }>('/api/accounts')
      setItems(res.items)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load, tick])

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const sync = () => run(async () => setItems((await postJson<{ items: AccountItem[] }>('/api/accounts/sync')).items))

  const activate = (item: AccountItem) =>
    run(async () => {
      if (!window.confirm(`切换到「${item.label}」？\n切换对新会话生效，可能影响正在运行的会话（以 opencode 实际行为为准）。`)) return
      await writeApi(`/api/accounts/${encodeURIComponent(item.credentialId)}/activate`, 'POST')
      await load()
    })

  const rename = (item: AccountItem) =>
    run(async () => {
      const label = window.prompt('新的账号标签：', item.label)
      if (!label || !label.trim() || label.trim() === item.label) return
      await writeApi(`/api/accounts/${encodeURIComponent(item.credentialId)}`, 'PATCH', { label: label.trim() })
      await load()
    })

  const remove = (item: AccountItem) =>
    run(async () => {
      if (!window.confirm(`删除账号「${item.label}」(${item.integrationId})？此操作会调用 opencode 官方删除凭证。`)) return
      await writeApi(`/api/accounts/${encodeURIComponent(item.credentialId)}`, 'DELETE')
      await load()
    })

  const copyLogin = () => {
    void navigator.clipboard?.writeText('opencode auth login').then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>账号</h2>
          <p className="muted">账号来源于 opencode 已存凭证；environment 类型只读。</p>
        </div>
        <button onClick={() => void sync()} disabled={busy}>
          同步账号
        </button>
      </div>
      {error && <div className="error-banner">{error}</div>}
      <div className="panel">
        <div className="login-hint">
          新增账号请在终端执行 <code>opencode auth login</code>（本工具不在 Web 表单收集密钥）。
          <button onClick={copyLogin}>{copied ? '已复制' : '复制命令'}</button>
        </div>
      </div>
      <div className="panel table-wrap">
        {items === null ? (
          <div className="muted">加载中…</div>
        ) : items.length === 0 ? (
          <div className="muted">没有发现账号。</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>集成</th>
                <th>标签</th>
                <th>类型</th>
                <th>激活</th>
                <th>最近同步</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.credentialId}>
                  <td>
                    <code>{item.integrationId}</code>
                  </td>
                  <td>{item.label}</td>
                  <td>{item.credentialType}</td>
                  <td>{item.active ? '是' : '否'}</td>
                  <td>{formatTime(item.lastSeenAt)}</td>
                  <td className="actions">
                    {item.readonly ? (
                      <span className="muted">只读</span>
                    ) : (
                      <>
                        <button disabled={busy || item.active} onClick={() => void activate(item)}>
                          {item.active ? '当前激活' : '切换'}
                        </button>
                        <button disabled={busy} onClick={() => void rename(item)}>
                          改名
                        </button>
                        <button className="danger" disabled={busy} onClick={() => void remove(item)}>
                          删除
                        </button>
                      </>
                    )}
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
