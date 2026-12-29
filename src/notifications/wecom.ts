import type { WecomChannelConfig } from '../core/types'
import { extractWebhookSecrets, redactSecrets } from './redact'

export interface WecomOptions {
  userAgent?: string
  timeoutMs?: number
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

export async function sendWecom(config: WecomChannelConfig, markdown: string, options: WecomOptions = {}): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 10000
  const userAgent = options.userAgent ?? 'OpenCode-Workbench/0.1'
  const secrets = extractWebhookSecrets(config.webhookUrl)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    let res: Response
    try {
      res = await fetch(config.webhookUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': userAgent,
        },
        body: JSON.stringify({ msgtype: 'markdown', markdown: { content: markdown } }),
        signal: controller.signal,
      })
    } catch (error) {
      const raw = errorMessage(error)
      const isAbort = error instanceof Error && (error.name === 'AbortError' || /abort/i.test(raw))
      const detail = isAbort ? `请求超时（${timeoutMs}ms）` : raw
      throw new Error(`企业微信发送失败：${redactSecrets(detail, secrets)}`)
    }
    let text: string
    try {
      text = await res.text()
    } catch (error) {
      throw new Error(`企业微信发送失败：${redactSecrets(errorMessage(error), secrets)}`)
    }
    if (!res.ok) {
      throw new Error(`企业微信发送失败：HTTP ${res.status}`)
    }
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      throw new Error('企业微信发送失败：响应不是合法 JSON')
    }
    const body = (json ?? {}) as { errcode?: unknown; errmsg?: unknown }
    if (body.errcode !== 0) {
      const errmsg = typeof body.errmsg === 'string' && body.errmsg ? body.errmsg : '未知错误'
      const errcode = typeof body.errcode === 'number' ? body.errcode : 'unknown'
      throw new Error(`企业微信发送失败：${redactSecrets(errmsg, secrets)} (errcode=${errcode})`)
    }
  } finally {
    clearTimeout(timer)
  }
}
