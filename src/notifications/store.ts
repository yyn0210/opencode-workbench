import fs from 'node:fs'
import path from 'node:path'
import type {
  EmailChannelConfig,
  NotificationChannel,
  NotificationChannelConfig,
  NotificationChannelType,
  WecomChannelConfig,
} from '../core/types'

function parseChannel(raw: unknown): NotificationChannel | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !r.id) return null
  if (typeof r.name !== 'string' || !r.name) return null
  if (r.type !== 'email' && r.type !== 'wecom') return null
  if (!r.config || typeof r.config !== 'object') return null
  const c = r.config as Record<string, unknown>
  let config: NotificationChannelConfig
  if (r.type === 'email') {
    if (
      typeof c.host !== 'string' ||
      typeof c.port !== 'number' ||
      typeof c.secure !== 'boolean' ||
      typeof c.username !== 'string' ||
      typeof c.password !== 'string' ||
      typeof c.from !== 'string' ||
      !Array.isArray(c.to)
    ) {
      return null
    }
    const to = c.to.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    config = {
      host: c.host,
      port: c.port,
      secure: c.secure,
      username: c.username,
      password: c.password,
      from: c.from,
      to,
    } satisfies EmailChannelConfig
  } else {
    if (typeof c.webhookUrl !== 'string' || !c.webhookUrl) return null
    config = { webhookUrl: c.webhookUrl } satisfies WecomChannelConfig
  }
  return {
    id: r.id,
    name: r.name,
    type: r.type as NotificationChannelType,
    enabled: r.enabled !== false,
    selected: r.selected === true,
    config,
    createdAt: typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : 0,
    updatedAt: typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : 0,
  }
}

/**
 * Local store for notification channels.
 * Full channel configuration (including SMTP password / WeCom webhook URL)
 * lives in `<dataDir>/channels.json` (mode 0600) and never in workbench.db.
 */
export class NotificationChannelStore {
  constructor(private readonly filePath: string) {}

  private readChannels(): NotificationChannel[] {
    if (!fs.existsSync(this.filePath)) return []
    let parsed: unknown
    try {
      parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
    } catch (error) {
      throw new Error(`channels.json 解析失败：${error instanceof Error ? error.message : String(error)}`)
    }
    const list = (parsed as { channels?: unknown })?.channels
    if (!Array.isArray(list)) return []
    const out: NotificationChannel[] = []
    for (const raw of list) {
      const channel = parseChannel(raw)
      if (channel) out.push(channel)
    }
    return out
  }

  private writeChannels(channels: NotificationChannel[]): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, channels }, null, 2), { encoding: 'utf8', mode: 0o600 })
    try {
      fs.chmodSync(tmp, 0o600)
    } catch {
      // Windows / FS without chmod support
    }
    fs.renameSync(tmp, this.filePath)
    try {
      fs.chmodSync(this.filePath, 0o600)
    } catch {
      // ignore
    }
  }

  list(): NotificationChannel[] {
    return this.readChannels()
  }

  get(id: string): NotificationChannel | null {
    return this.readChannels().find((channel) => channel.id === id) ?? null
  }

  add(channel: NotificationChannel): void {
    const channels = this.readChannels()
    channels.push(channel)
    this.writeChannels(channels)
  }

  update(channel: NotificationChannel): void {
    const channels = this.readChannels()
    const index = channels.findIndex((item) => item.id === channel.id)
    if (index === -1) return
    channels[index] = channel
    this.writeChannels(channels)
  }

  remove(id: string): boolean {
    const channels = this.readChannels()
    const next = channels.filter((channel) => channel.id !== id)
    if (next.length === channels.length) return false
    this.writeChannels(next)
    return true
  }
}
