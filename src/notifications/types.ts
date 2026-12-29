import type {
  EmailChannelConfig,
  NotificationChannel,
  NotificationChannelType,
  NotificationDeliveryRecord,
  WecomChannelConfig,
} from '../core/types'

export class NotificationChannelError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'NotificationChannelError'
  }
}

export interface EmailChannelConfigView {
  host: string
  port: number
  secure: boolean
  username: string
  from: string
  to: string[]
  hasPassword: boolean
}

export interface WecomChannelConfigView {
  hasWebhook: boolean
  webhookUrlMasked: string
}

export type ChannelConfigView = EmailChannelConfigView | WecomChannelConfigView

export interface ChannelView {
  id: string
  name: string
  type: NotificationChannelType
  enabled: boolean
  selected: boolean
  config: ChannelConfigView
  createdAt: number
  updatedAt: number
  lastDelivery: NotificationDeliveryRecord | null
}

export interface NotificationAlertContext {
  eventId?: number
  credentialId: string
  accountName: string
  meterKey: string
  severity: string
  threshold: number
  value: number
  source: string
  triggeredAt: number
  resetAt: number | null
}

export interface RenderedMessage {
  subject: string
  text: string
  markdown: string
  summary: string
}

export function severityLabel(severity: string): string {
  if (severity === 'critical') return '严重'
  if (severity === 'warning') return '预警'
  return severity || '预警'
}

export function noticeSourceLabel(source: string): string {
  if (source === 'official') return '官方'
  if (source === 'opencode_local') return 'opencode'
  return source || '未知'
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

export function formatMessageTime(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '未知'
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function formatPercent(value: number): string {
  if (!Number.isFinite(value)) return '0'
  return String(Math.round(value * 10) / 10)
}

function messageLines(ctx: NotificationAlertContext): Array<{ label: string; value: string }> {
  return [
    { label: '级别', value: `${severityLabel(ctx.severity)}（${ctx.severity}）` },
    { label: '账号', value: ctx.accountName },
    { label: '指标', value: ctx.meterKey },
    { label: '阈值', value: `${formatPercent(ctx.threshold)}%` },
    { label: '触发值', value: `${formatPercent(ctx.value)}%` },
    { label: '数据来源', value: noticeSourceLabel(ctx.source) },
    { label: '触发时间', value: formatMessageTime(ctx.triggeredAt) },
    { label: '重置时间', value: ctx.resetAt ? formatMessageTime(ctx.resetAt) : '重置时间未知' },
  ]
}

export function alertContextFromRecord(
  alert: {
    credentialId: string
    meterKey: string
    severity?: string
    threshold?: number
    value: number
    source: string
    triggeredAt: number
    resetAt: number | null
  },
  accountName: string,
): NotificationAlertContext {
  return {
    credentialId: alert.credentialId,
    accountName,
    meterKey: alert.meterKey,
    severity: alert.severity ?? 'warning',
    threshold: alert.threshold ?? 0,
    value: alert.value,
    source: alert.source,
    triggeredAt: alert.triggeredAt,
    resetAt: alert.resetAt,
  }
}

export function renderAlertMessage(ctx: NotificationAlertContext): RenderedMessage {
  const sev = severityLabel(ctx.severity)
  const lines = messageLines(ctx)
  const subject = `[OpenCode Workbench][${sev}] ${ctx.accountName} · ${ctx.meterKey} ${formatPercent(ctx.value)}%`
  const text = ['OpenCode Workbench 额度告警', ...lines.map((line) => `${line.label}：${line.value}`)].join('\n')
  const markdown = [
    '## OpenCode Workbench 额度告警',
    ...lines.map((line) => `- **${line.label}**：${line.value}`),
  ].join('\n')
  const summary = `${ctx.accountName} · ${ctx.meterKey} · ${sev} ${formatPercent(ctx.value)}%`
  return { subject, text, markdown, summary }
}

export function renderTestMessage(now: number): RenderedMessage {
  const ctx: NotificationAlertContext = {
    credentialId: 'test',
    accountName: '示例账号',
    meterKey: 'monthly',
    severity: 'warning',
    threshold: 80,
    value: 85,
    source: 'official',
    triggeredAt: now,
    resetAt: null,
  }
  const lines = messageLines(ctx)
  const subject = '[OpenCode Workbench] 测试通知'
  const intro = '这是一条测试消息，用于验证通知渠道配置是否可用。'
  const text = ['OpenCode Workbench 测试通知', intro, ...lines.map((line) => `${line.label}：${line.value}`)].join('\n')
  const markdown = [
    '## OpenCode Workbench 测试通知',
    intro,
    ...lines.map((line) => `- **${line.label}**：${line.value}`),
  ].join('\n')
  return { subject, text, markdown, summary: '测试通知' }
}

export function maskWebhookUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl)
    if (url.searchParams.has('key')) url.searchParams.set('key', '***')
    url.username = ''
    url.password = ''
    return url.toString()
  } catch {
    return '***'
  }
}

function maskEmailConfig(config: EmailChannelConfig): EmailChannelConfigView {
  return {
    host: config.host,
    port: config.port,
    secure: config.secure,
    username: config.username,
    from: config.from,
    to: [...config.to],
    hasPassword: config.password.length > 0,
  }
}

function maskWecomConfig(config: WecomChannelConfig): WecomChannelConfigView {
  return {
    hasWebhook: config.webhookUrl.length > 0,
    webhookUrlMasked: maskWebhookUrl(config.webhookUrl),
  }
}

export function toChannelView(channel: NotificationChannel, lastDelivery: NotificationDeliveryRecord | null): ChannelView {
  const config =
    channel.type === 'email'
      ? maskEmailConfig(channel.config as EmailChannelConfig)
      : maskWecomConfig(channel.config as WecomChannelConfig)
  return {
    id: channel.id,
    name: channel.name,
    type: channel.type,
    enabled: channel.enabled,
    selected: channel.selected,
    config,
    createdAt: channel.createdAt,
    updatedAt: channel.updatedAt,
    lastDelivery,
  }
}
