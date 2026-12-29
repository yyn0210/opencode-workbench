import { useCallback, useEffect, useState } from 'react'
import { api, formatTime, postJson, writeApi, type AccountItem } from '../api'

export function AccountsPage({ tick }: { tick: number }) {
  const [items, setItems] = useState<AccountItem[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [apiKey, setApiKey] = useState('')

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

  const add = () =>
    run(async () => {
      if (!apiKey.trim()) throw new Error('请输入 OpenCode Console 只读 API key')
      await writeApi('/api/accounts', 'POST', { name: name.trim(), apiKey: apiKey.trim() })
      setName('')
      setApiKey('')
      await load()
    })

  const rename = (item: AccountItem) =>
    run(async () => {
      const next = window.prompt('新的账号名称：', item.name || item.label)
      if (!next || !next.trim() || next.trim() === (item.name || item.label)) return
      await writeApi(`/api/accounts/${encodeURIComponent(item.credentialId)}`, 'PATCH', { name: next.trim() })
      await load()
    })

  const remove = (item: AccountItem) =>
    run(async () => {
      if (!window.confirm(`删除账号「${item.name || item.label}」？将仅移除本工具保存的 API key 配置。`)) return
      await writeApi(`/api/accounts/${encodeURIComponent(item.credentialId)}`, 'DELETE')
      await load()
    })

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>账号</h2>
          <p className="muted">
            支持配置多个账号：每个账号 = 一个 OpenCode Console 只读 API key + 自定义账号名称；所有信息通过 Console REST API 获取（不再依赖本机 opencode CLI / 数据库）。
            {items && items.length > 0 ? ` 已配置 ${items.length} 个账号。` : ''}
          </p>
        </div>
        <button onClick={() => void sync()} disabled={busy}>
          同步账号
        </button>
      </div>
      {error && <div className="error-banner">{error}</div>}

      <div className="panel add-form">
        <div className="add-form-title">添加账号（OpenCode Console 只读 API key）</div>
        <div className="add-form-row">
          <input placeholder="账号名称（如：主力账号，可选，默认使用工作区名称）" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
          <input
            type="password"
            placeholder="oc_sk_...（OpenCode Console 只读 API key）"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            autoComplete="off"
          />
          <button className="primary" disabled={busy || !apiKey.trim()} onClick={() => void add()}>
            校验并添加
          </button>
        </div>
        <p className="muted small-note">
          Key 会保存在本机数据目录的 <code>accounts.json</code>（权限 0600）；不会出现在接口响应、SSE、日志或 workbench.db 中。也可改用环境变量{' '}
          <code>OCW_CONSOLE_ACCOUNTS</code> / <code>OCW_CONSOLE_API_KEY</code> / <code>OCW_CONSOLE_API_KEYS</code>（不落盘）。
        </p>
      </div>

      <div className="panel table-wrap">
        {items === null ? (
          <div className="muted">加载中…</div>
        ) : items.length === 0 ? (
          <div className="muted">尚未配置账号。添加一个 OpenCode Console 只读 API key 即可开始。</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>账号名称</th>
                <th>工作区</th>
                <th>身份</th>
                <th>Key 前缀</th>
                <th>权限 / 角色</th>
                <th>来源</th>
                <th>最近同步</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.credentialId}>
                  <td>{item.name || item.label}</td>
                  <td>
                    {item.workspaceName || '—'}
                    {item.workspaceId ? <div className="muted small-note">{item.workspaceId}</div> : null}
                  </td>
                  <td>
                    {item.identity || '—'}
                    {item.lastError ? <div className="text-critical small-note">{item.lastError}</div> : null}
                  </td>
                  <td>
                    <code>{item.keyPrefix || '—'}</code>
                  </td>
                  <td>
                    {item.permissions || '—'}
                    {item.effectiveRole ? <span className="muted"> / {item.effectiveRole}</span> : null}
                    {item.scopes.length > 0 ? <div className="muted small-note">{item.scopes.join(', ')}</div> : null}
                  </td>
                  <td>{item.source === 'env' ? '环境变量' : 'accounts.json'}</td>
                  <td>{item.updatedAt ? formatTime(item.updatedAt) : '—'}</td>
                  <td className="actions">
                    {item.source === 'env' ? (
                      <span className="muted">只读</span>
                    ) : (
                      <>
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
