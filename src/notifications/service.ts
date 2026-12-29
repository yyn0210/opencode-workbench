import { randomBytes } from 'node:crypto'
import type {
  AlertEventRecord,
  EmailChannelConfig,
  NotificationChannel,
  NotificationChannelConfig,
  NotificationChannelType,
  NotificationDeliveryKind,
  NotificationDeliveryRecord,
  NotificationDeliveryStatus,
  WecomChannelConfig,
} from '../core/types'
import type { Repository } from '../store/repository'
import { sendEmail } from './email'
import { extractWebhookSecrets, redactSecrets } from './redact'
import { NotificationChannelStore } from './store'
import {
  NotificationChannelError,
  alertContextFromRecord,
  renderAlertMessage,
  renderTestMessage,
  toChannelView,
  type ChannelView,
  type RenderedMessage,
} from './types'
import { sendWecom } from './wecom'

export interface NotificationEventSink {
  emit(type: 'channel.changed' | 'notification.delivery', data: Record<string, unknown>): void
}

export interface NotificationServiceOptions {
  repo: Repository
  store: NotificationChannelStore
  events?: NotificationEventSink
  userAgent?: string
  now?: () => number
  sendEmail?: (config: EmailChannelConfig, message: RenderedMessage) => Promise<void>
  sendWecom?: (config: WecomChannelConfig, message: RenderedMessage) => Promise<void>
}

export interface TestChannelResult {
  ok: boolean
  error?: string
  delivery: NotificationDeliveryRecord
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function bad(message: string): never {
  throw new NotificationChannelError(message, 400)
}

function parseName(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) bad('渠道名称必须是非空字符串')
  const name = raw.trim()
  if (name.length > 100) bad('渠道名称不能超过 100 个字符')
  return name
}

function parseType(raw: unknown): NotificationChannelType {
  if (raw !== 'email' && raw !== 'wecom') bad('渠道类型必须是 email 或 wecom')
  return raw
}

function parseBoolean(raw: unknown, field: string): boolean {
  if (typeof raw !== 'boolean') bad(`${field} 必须是布尔值`)
  return raw
}

function parsePort(raw: unknown, fallback: number): number {
  if (raw === undefined) return fallback
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > 65535) {
    bad('email 端口必须是 1–65535 的整数')
  }
  return raw
}

function parseEmailConfig(raw: unknown, existing: EmailChannelConfig | null): EmailChannelConfig {
  if (!isObject(raw)) {
    if (existing) return { ...existing, to: [...existing.to] }
    bad('email 渠道缺少 config 对象')
  }
  const c = raw
  const hostRaw = c.host !== undefined ? c.host : existing?.host
  if (typeof hostRaw !== 'string' || !hostRaw.trim()) bad('email 渠道缺少 host')
  const port = parsePort(c.port, existing?.port ?? 587)
  const secureRaw = c.secure !== undefined ? c.secure : (existing?.secure ?? false)
  if (typeof secureRaw !== 'boolean') bad('email secure 必须是布尔值')
  const usernameRaw = c.username !== undefined ? c.username : (existing?.username ?? '')
  if (typeof usernameRaw !== 'string') bad('email username 必须是字符串')
  const username = usernameRaw.trim()
  let password: string
  if (c.password !== undefined && c.password !== null) {
    if (typeof c.password !== 'string') bad('email password 必须是字符串')
    password = c.password !== '' ? c.password : (existing?.password ?? '')
  } else {
    password = existing?.password ?? ''
  }
  const fromRaw = c.from !== undefined ? c.from : existing?.from
  if (typeof fromRaw !== 'string' || !fromRaw.trim()) bad('email 渠道缺少 from')
  const from = fromRaw.trim()
  const toRaw = c.to !== undefined ? c.to : existing?.to
  if (!Array.isArray(toRaw) || toRaw.some((v) => typeof v !== 'string')) {
    bad('email 渠道的 to 必须是非空字符串数组')
  }
  const to = (toRaw as string[]).map((v) => v.trim()).filter((v) => v.length > 0)
  if (to.length === 0) bad('email 渠道的 to 至少需要一个收件人')
  if (username && !password) bad('email 渠道配置了 username 时必须提供 password')
  return { host: hostRaw.trim(), port, secure: secureRaw, username, password, from, to }
}

function validateWebhookUrl(value: string): void {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    bad('wecom webhookUrl 必须是合法 URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    bad('wecom webhookUrl 仅支持 http/https')
  }
}

function parseWecomConfig(raw: unknown, existing: WecomChannelConfig | null): WecomChannelConfig {
  if (!isObject(raw)) {
    if (existing) return { ...existing }
    bad('wecom 渠道缺少 config 对象')
  }
  let webhookUrl = existing?.webhookUrl ?? ''
  const rawUrl = raw.webhookUrl
  if (rawUrl !== undefined && rawUrl !== null) {
    if (typeof rawUrl !== 'string') bad('wecom webhookUrl 必须是字符串')
    const trimmed = rawUrl.trim()
    if (trimmed !== '') webhookUrl = trimmed
  }
  if (!webhookUrl) bad('wecom 渠道缺少 webhookUrl')
  validateWebhookUrl(webhookUrl)
  return { webhookUrl }
}

export class NotificationService {
  private readonly pending = new Set<Promise<void>>()
  private readonly now: () => number
  private readonly events?: NotificationEventSink
  private readonly deliverEmail: (config: EmailChannelConfig, message: RenderedMessage) => Promise<void>
  private readonly deliverWecom: (config: WecomChannelConfig, message: RenderedMessage) => Promise<void>

  constructor(private readonly options: NotificationServiceOptions) {
    this.now = options.now ?? (() => Date.now())
    this.events = options.events
    this.deliverEmail =
      options.sendEmail ??
      (async (config, message) => {
        await sendEmail(config, { subject: message.subject, text: message.text })
      })
    this.deliverWecom =
      options.sendWecom ??
      (async (config, message) => {
        await sendWecom(config, message.markdown, { userAgent: options.userAgent })
      })
  }

  channelView(channel: NotificationChannel): ChannelView {
    return toChannelView(channel, this.options.repo.getLatestNotificationDelivery(channel.id))
  }

  listChannels(): ChannelView[] {
    return this.options.store.list().map((channel) => this.channelView(channel))
  }

  createChannel(rawBody: unknown): ChannelView {
    if (!isObject(rawBody)) bad('请求体必须是 JSON 对象')
    const name = parseName(rawBody.name)
    const type = parseType(rawBody.type)
    const enabled = rawBody.enabled === undefined ? true : parseBoolean(rawBody.enabled, 'enabled')
    const selected = rawBody.selected === undefined ? false : parseBoolean(rawBody.selected, 'selected')
    const config =
      type === 'email' ? parseEmailConfig(rawBody.config, null) : parseWecomConfig(rawBody.config, null)
    const now = this.now()
    const channel: NotificationChannel = {
      id: `ch_${randomBytes(8).toString('hex')}`,
      name,
      type,
      enabled,
      selected,
      config,
      createdAt: now,
      updatedAt: now,
    }
    this.options.store.add(channel)
    this.events?.emit('channel.changed', { action: 'created', channelId: channel.id })
    return toChannelView(channel, null)
  }

  updateChannel(id: string, rawBody: unknown): ChannelView {
    const existing = this.options.store.get(id)
    if (!existing) throw new NotificationChannelError('通知渠道不存在', 404)
    if (!isObject(rawBody)) bad('请求体必须是 JSON 对象')
    if (rawBody.type !== undefined && rawBody.type !== existing.type) bad('渠道类型不可修改')
    const name = rawBody.name === undefined ? existing.name : parseName(rawBody.name)
    const enabled = rawBody.enabled === undefined ? existing.enabled : parseBoolean(rawBody.enabled, 'enabled')
    const selected = rawBody.selected === undefined ? existing.selected : parseBoolean(rawBody.selected, 'selected')
    let configInput: unknown = {}
    if (rawBody.config !== undefined && rawBody.config !== null) {
      if (!isObject(rawBody.config)) bad('config 必须是对象')
      configInput = rawBody.config
    }
    const config: NotificationChannelConfig =
      existing.type === 'email'
        ? parseEmailConfig(configInput, existing.config as EmailChannelConfig)
        : parseWecomConfig(configInput, existing.config as WecomChannelConfig)
    const updated: NotificationChannel = { ...existing, name, enabled, selected, config, updatedAt: this.now() }
    this.options.store.update(updated)
    this.events?.emit('channel.changed', { action: 'updated', channelId: id })
    return this.channelView(updated)
  }

  deleteChannel(id: string): void {
    if (!this.options.store.remove(id)) throw new NotificationChannelError('通知渠道不存在', 404)
    this.events?.emit('channel.changed', { action: 'deleted', channelId: id })
  }

  private sanitizeError(error: unknown, channel: NotificationChannel): string {
    const base = error instanceof Error ? error.message : String(error)
    const secrets =
      channel.type === 'email'
        ? [(channel.config as EmailChannelConfig).password]
        : extractWebhookSecrets((channel.config as WecomChannelConfig).webhookUrl)
    return redactSecrets(base, secrets)
  }

  private async attempt(
    channel: NotificationChannel,
    message: RenderedMessage,
    kind: NotificationDeliveryKind,
    eventId: number | null,
  ): Promise<NotificationDeliveryRecord> {
    const attemptedAt = this.now()
    let status: NotificationDeliveryStatus = 'sent'
    let error: string | null = null
    try {
      if (channel.type === 'email') {
        await this.deliverEmail(channel.config as EmailChannelConfig, message)
      } else {
        await this.deliverWecom(channel.config as WecomChannelConfig, message)
      }
    } catch (err) {
      status = 'failed'
      error = this.sanitizeError(err, channel)
    }
    const delivery = this.options.repo.insertNotificationDelivery({
      channelId: channel.id,
      channelName: channel.name,
      channelType: channel.type,
      kind,
      eventId,
      status,
      error,
      summary: message.summary,
      attemptedAt,
    })
    this.events?.emit('notification.delivery', {
      deliveryId: delivery.id,
      channelId: delivery.channelId,
      kind: delivery.kind,
      status: delivery.status,
      error: delivery.error,
    })
    return delivery
  }

  async testChannel(id: string): Promise<TestChannelResult> {
    const channel = this.options.store.get(id)
    if (!channel) throw new NotificationChannelError('通知渠道不存在', 404)
    const message = renderTestMessage(this.now())
    const delivery = await this.attempt(channel, message, 'test', null)
    if (delivery.status === 'sent') return { ok: true, delivery }
    return { ok: false, error: delivery.error ?? '发送失败', delivery }
  }

  async sendAlert(alert: AlertEventRecord): Promise<void> {
    let notifyEnabled = true
    try {
      notifyEnabled = this.options.repo.getSettings().notifyEnabled
    } catch {
      notifyEnabled = true
    }
    if (!notifyEnabled) return
    const channels = this.options.store.list().filter((channel) => channel.enabled && channel.selected)
    if (channels.length === 0) return
    const account = this.options.repo.getAccount(alert.credentialId)
    const accountName = account?.label || alert.label || alert.credentialId
    const message = renderAlertMessage(alertContextFromRecord(alert, accountName))
    await Promise.all(
      channels.map(async (channel) => {
        await this.attempt(channel, message, 'alert', alert.id)
      }),
    )
  }

  notifyAlerts(alerts: AlertEventRecord[]): void {
    for (const alert of alerts) {
      const task = this.sendAlert(alert).catch(() => undefined)
      this.pending.add(task)
      void task.finally(() => {
        this.pending.delete(task)
      })
    }
  }

  async flush(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.allSettled([...this.pending])
    }
  }
}
