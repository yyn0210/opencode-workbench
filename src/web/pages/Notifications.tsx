import { useCallback, useEffect, useState } from 'react'
import {
  api,
  formatTime,
  writeApi,
  type EmailChannelConfigView,
  type NotificationChannelItem,
  type NotificationDeliveryItem,
  type NotificationTestResult,
  type WecomChannelConfigView,
} from '../api'

interface ChannelForm {
  mode: 'create' | 'edit'
  id: string | null
  name: string
  type: 'email' | 'wecom'
  enabled: boolean
  selected: boolean
  host: string
  port: string
  secure: boolean
  username: string
  password: string
  from: string
  to: string
  webhookUrl: string
}

const EMPTY_FORM: ChannelForm = {
  mode: 'create',
  id: null,
  name: '',
  type: 'email',
  enabled: true,
  selected: false,
  host: '',
  port: '587',
  secure: false,
  username: '',
  password: '',
  from: '',
  to: '',
  webhookUrl: '',
}

function formFromChannel(channel: NotificationChannelItem): ChannelForm {
  if (channel.type === 'email') {
    const config = channel.config as EmailChannelConfigView
    return {
      mode: 'edit',
      id: channel.id,
      name: channel.name,
      type: 'email',
      enabled: channel.enabled,
      selected: channel.selected,
      host: config.host,
      port: String(config.port),
      secure: config.secure,
      username: config.username,
      password: '',
      from: config.from,
      to: config.to.join(', '),
      webhookUrl: '',
    }
  }
  return {
    ...EMPTY_FORM,
    mode: 'edit',
    id: channel.id,
    name: channel.name,
    type: 'wecom',
    enabled: channel.enabled,
    selected: channel.selected,
  }
}

function configSummary(channel: NotificationChannelItem): string {
  if (channel.type === 'email') {
    const config = channel.config as EmailChannelConfigView
    return `${config.host}:${config.port}${config.secure ? ' · SSL' : ''} → ${config.to.join(', ')}`
  }
  const config = channel.config as WecomChannelConfigView
  return config.webhookUrlMasked
}

function typeLabel(type: 'email' | 'wecom'): string {
  return type === 'email' ? '邮箱' : '企业微信'
}

function deliveryBadge(delivery: NotificationDeliveryItem | null) {
  if (!delivery) return <span className="muted">未发送</span>
  return (
    <span className="delivery-status">
      <span className={`status ${delivery.status === 'sent' ? 'status-healthy' : 'status-exhausted'}`}>
        {delivery.status === 'sent' ? '成功' : '失败'}
      </span>
      <span className="muted small-note"> {formatTime(delivery.attemptedAt)}</span>
    </span>
  )
}

export function NotificationsPage({ tick }: { tick: number }) {
  const [channels, setChannels] = useState<NotificationChannelItem[]>([])
  const [deliveries, setDeliveries] = useState<NotificationDeliveryItem[]>([])
  const [form, setForm] = useState<ChannelForm>(EMPTY_FORM)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const [c, d] = await Promise.all([
        api<{ items: NotificationChannelItem[] }>('/api/notification-channels'),
        api<{ items: NotificationDeliveryItem[] }>('/api/notification-deliveries?limit=100'),
      ])
      setChannels(c.items)
      setDeliveries(d.items)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load, tick])

  const patchForm = (patch: Partial<ChannelForm>) => {
    setForm((prev) => ({ ...prev, ...patch }))
    setNotice(null)
  }

  const resetForm = () => {
    setForm(EMPTY_FORM)
    setNotice(null)
  }

  const save = async () => {
    setError(null)
    setNotice(null)
    setBusy(true)
    try {
      const config =
        form.type === 'email'
          ? {
              host: form.host,
              port: Number(form.port),
              secure: form.secure,
              username: form.username,
              from: form.from,
              to: form.to
                .split(/[,;\n，；]+/)
                .map((s) => s.trim())
                .filter(Boolean),
              ...(form.password ? { password: form.password } : {}),
            }
          : {
              ...(form.webhookUrl.trim() ? { webhookUrl: form.webhookUrl.trim() } : {}),
            }
      const payload = {
        name: form.name,
        type: form.type,
        enabled: form.enabled,
        selected: form.selected,
        config,
      }
      if (form.mode === 'create') {
        await writeApi<{ ok: boolean; item: NotificationChannelItem }>('/api/notification-channels', 'POST', payload)
        setNotice({ kind: 'ok', text: `已创建渠道「${form.name.trim()}」` })
        setForm(EMPTY_FORM)
      } else if (form.id) {
        await writeApi<{ ok: boolean; item: NotificationChannelItem }>(
          `/api/notification-channels/${encodeURIComponent(form.id)}`,
          'PATCH',
          payload,
        )
        setNotice({ kind: 'ok', text: '渠道已保存' })
        setForm(EMPTY_FORM)
      }
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const toggle = async (channel: NotificationChannelItem, field: 'enabled' | 'selected') => {
    setError(null)
    setNotice(null)
    try {
      await writeApi(`/api/notification-channels/${encodeURIComponent(channel.id)}`, 'PATCH', {
        [field]: !channel[field],
      })
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const remove = async (channel: NotificationChannelItem) => {
    if (!window.confirm(`删除通知渠道「${channel.name}」？历史投递记录会保留。`)) return
    setError(null)
    setNotice(null)
    try {
      await writeApi(`/api/notification-channels/${encodeURIComponent(channel.id)}`, 'DELETE')
      if (form.id === channel.id) setForm(EMPTY_FORM)
      setNotice({ kind: 'ok', text: `已删除渠道「${channel.name}」` })
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const testSend = async (channel: NotificationChannelItem) => {
    setError(null)
    setNotice(null)
    setBusy(true)
    try {
      const result = await writeApi<NotificationTestResult>(
        `/api/notification-channels/${encodeURIComponent(channel.id)}/test`,
        'POST',
      )
      if (result.ok) {
        setNotice({ kind: 'ok', text: `测试发送成功：${channel.name}` })
      } else {
        setNotice({ kind: 'error', text: `测试发送失败（${channel.name}）：${result.error ?? '未知错误'}` })
      }
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const editing =
    form.mode === 'edit' && form.id ? channels.find((c) => c.id === form.id) ?? null : null

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>通知渠道</h2>
          <p className="muted">
            内置邮箱（SMTP）与企业微信群机器人 Webhook。告警事件会发送到所有“启用 + 用于告警”的渠道；密钥仅保存在本机
            channels.json，不写入 workbench.db。
          </p>
        </div>
        <button onClick={resetForm}>新增渠道</button>
      </div>
      {error && <div className="error-banner">{error}</div>}
      {notice && (
        <div className={notice.kind === 'ok' ? 'alert-ok' : 'error-banner'}>{notice.text}</div>
      )}

      <div className="panel table-wrap">
        <table>
          <thead>
            <tr>
              <th>名称</th>
              <th>类型</th>
              <th>配置</th>
              <th>启用</th>
              <th>用于告警</th>
              <th>最近投递</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {channels.map((channel) => (
              <tr key={channel.id}>
                <td>
                  <strong>{channel.name}</strong>
                </td>
                <td>
                  <span className="tag">{typeLabel(channel.type)}</span>
                </td>
                <td className="config-cell">{configSummary(channel)}</td>
                <td>
                  <input
                    type="checkbox"
                    checked={channel.enabled}
                    onChange={() => void toggle(channel, 'enabled')}
                    aria-label={`${channel.name} 启用`}
                  />
                </td>
                <td>
                  <input
                    type="checkbox"
                    checked={channel.selected}
                    onChange={() => void toggle(channel, 'selected')}
                    aria-label={`${channel.name} 用于告警`}
                  />
                </td>
                <td>
                  {deliveryBadge(channel.lastDelivery)}
                  {channel.lastDelivery?.error && (
                    <div className="text-critical small-note">{channel.lastDelivery.error}</div>
                  )}
                </td>
                <td>
                  <div className="actions">
                    <button onClick={() => setForm(formFromChannel(channel))}>编辑</button>
                    <button disabled={busy} onClick={() => void testSend(channel)}>
                      测试发送
                    </button>
                    <button className="danger" onClick={() => void remove(channel)}>
                      删除
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {channels.length === 0 && (
              <tr>
                <td colSpan={7} className="muted">
                  尚未配置通知渠道。请在下方新增邮箱或企业微信渠道。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="panel">
        <div className="add-form-title">
          {form.mode === 'create' ? '新增通知渠道' : `编辑渠道${editing ? `：${editing.name}` : ''}`}
        </div>
        <div className="form-grid">
          <label>
            渠道名称
            <input value={form.name} onChange={(e) => patchForm({ name: e.target.value })} placeholder="例如：运维邮箱" />
          </label>
          <label>
            渠道类型
            <select
              value={form.type}
              disabled={form.mode === 'edit'}
              onChange={(e) => patchForm({ type: e.target.value as 'email' | 'wecom' })}
            >
              <option value="email">邮箱（SMTP）</option>
              <option value="wecom">企业微信（群机器人 Webhook）</option>
            </select>
          </label>
          {form.type === 'email' ? (
            <>
              <label>
                SMTP 主机
                <input value={form.host} onChange={(e) => patchForm({ host: e.target.value })} placeholder="smtp.example.com" />
              </label>
              <label>
                端口
                <input
                  type="number"
                  value={form.port}
                  onChange={(e) => patchForm({ port: e.target.value })}
                  placeholder="587"
                />
              </label>
              <label className="checkbox">
                <input type="checkbox" checked={form.secure} onChange={(e) => patchForm({ secure: e.target.checked })} />{' '}
                使用 SSL/TLS（secure）
              </label>
              <label>
                用户名
                <input value={form.username} onChange={(e) => patchForm({ username: e.target.value })} placeholder="可选" />
              </label>
              <label>
                密码
                <input
                  type="password"
                  value={form.password}
                  onChange={(e) => patchForm({ password: e.target.value })}
                  placeholder={form.mode === 'edit' ? '留空表示不修改' : 'SMTP 密码/授权码'}
                />
              </label>
              <label>
                发件人（From）
                <input value={form.from} onChange={(e) => patchForm({ from: e.target.value })} placeholder="workbench@example.com" />
              </label>
              <label>
                收件人（逗号分隔）
                <input value={form.to} onChange={(e) => patchForm({ to: e.target.value })} placeholder="ops@example.com, me@example.com" />
              </label>
            </>
          ) : (
            <label className="wide-field">
              群机器人 Webhook 地址
              <input
                value={form.webhookUrl}
                onChange={(e) => patchForm({ webhookUrl: e.target.value })}
                placeholder={
                  form.mode === 'edit' && editing
                    ? `留空表示不修改（当前：${(editing.config as WecomChannelConfigView).webhookUrlMasked}）`
                    : 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...'
                }
              />
            </label>
          )}
          <label className="checkbox">
            <input type="checkbox" checked={form.enabled} onChange={(e) => patchForm({ enabled: e.target.checked })} /> 启用渠道
          </label>
          <label className="checkbox">
            <input type="checkbox" checked={form.selected} onChange={(e) => patchForm({ selected: e.target.checked })} />{' '}
            用于告警通知
          </label>
        </div>
        <div className="form-actions">
          <button className="primary" disabled={busy} onClick={() => void save()}>
            {form.mode === 'create' ? '创建渠道' : '保存修改'}
          </button>
          {form.mode === 'edit' && <button onClick={resetForm}>取消编辑</button>}
          {form.mode === 'edit' && form.type === 'email' && (
            <span className="muted small-note">密码留空保持原值；其余字段会覆盖现有配置。</span>
          )}
          {form.mode === 'edit' && form.type === 'wecom' && (
            <span className="muted small-note">Webhook 留空保持原值。</span>
          )}
        </div>
      </div>

      <div className="page-head sub">
        <h3>投递记录</h3>
        <button onClick={() => void load()}>刷新记录</button>
      </div>
      <div className="panel table-wrap">
        {deliveries.length === 0 ? (
          <div className="muted">暂无通知投递记录。</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>时间</th>
                <th>渠道</th>
                <th>类别</th>
                <th>状态</th>
                <th>摘要</th>
                <th>错误</th>
              </tr>
            </thead>
            <tbody>
              {deliveries.map((delivery) => (
                <tr key={delivery.id}>
                  <td>{formatTime(delivery.attemptedAt)}</td>
                  <td>
                    {delivery.channelName} <span className="muted">· {typeLabel(delivery.channelType)}</span>
                  </td>
                  <td>{delivery.kind === 'alert' ? '告警' : '测试'}</td>
                  <td>
                    <span className={`status ${delivery.status === 'sent' ? 'status-healthy' : 'status-exhausted'}`}>
                      {delivery.status === 'sent' ? '成功' : '失败'}
                    </span>
                  </td>
                  <td>{delivery.summary || '—'}</td>
                  <td className={delivery.error ? 'text-critical' : 'muted'}>{delivery.error ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
