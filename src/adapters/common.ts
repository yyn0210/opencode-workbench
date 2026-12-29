import { QuotaFetchError, authErrorMessage, isCloudflareGateway } from '../core/errors'
import type { QuotaMeter } from '../core/types'

export interface HttpResult {
  status: number
  text: string
}

export async function httpGet(url: string, headers: Record<string, string>, timeoutMs: number): Promise<HttpResult> {
  let response: Response
  try {
    response = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'follow',
    })
  } catch (error) {
    const name = error instanceof Error ? error.name : ''
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new QuotaFetchError('timeout', '额度接口请求超时')
    }
    throw new QuotaFetchError('network', `额度接口网络错误: ${error instanceof Error ? error.message : String(error)}`)
  }
  let text = ''
  try {
    text = await response.text()
  } catch {
    text = ''
  }
  return { status: response.status, text }
}

export function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new QuotaFetchError('parse', `${what} 响应解析失败（非 JSON）`)
  }
}

export function assertStatusOk(result: HttpResult, what: string, allow: (status: number, text: string) => boolean = () => false): void {
  const { status, text } = result
  if (status >= 200 && status < 300) return
  if (allow(status, text)) return
  if (isCloudflareGateway(status, text)) {
    throw new QuotaFetchError('gateway', '网关拦截（Cloudflare 1010）：请检查 User-Agent 设置或稍后重试', status)
  }
  if (status === 401) {
    throw new QuotaFetchError('auth', authErrorMessage(text), 401)
  }
  if (status === 403) {
    throw new QuotaFetchError('forbidden', `无权限访问${what}`, 403)
  }
  if (status === 429) {
    throw new QuotaFetchError('http', `${what} 限流（HTTP 429）`, 429)
  }
  throw new QuotaFetchError('http', `${what} 返回 HTTP ${status}`, status)
}

export interface GoMeterRaw {
  status?: string
  percent?: number
  resetsAt?: string
}

export interface GoUsageRaw {
  usage?: {
    rolling?: GoMeterRaw
    weekly?: GoMeterRaw
    monthly?: GoMeterRaw
  }
}

export function parseResetsAt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value) {
    const parsed = Date.parse(value)
    if (!Number.isNaN(parsed)) return parsed
  }
  return undefined
}

export function parseGoUsage(input: unknown): QuotaMeter[] {
  const data = input as GoUsageRaw
  const usage = data?.usage
  if (!usage || typeof usage !== 'object') {
    throw new QuotaFetchError('parse', 'Go 用量响应缺少 usage 字段')
  }
  const defs: { key: string; label: string; raw: GoMeterRaw | undefined }[] = [
    { key: 'rolling_5h', label: '5 小时滚动', raw: usage.rolling },
    { key: 'weekly', label: '每周', raw: usage.weekly },
    { key: 'monthly', label: '每月', raw: usage.monthly },
  ]
  return defs.map(({ key, label, raw }) => {
    if (!raw || typeof raw !== 'object' || typeof raw.percent !== 'number' || !Number.isFinite(raw.percent)) {
      throw new QuotaFetchError('parse', `Go 用量响应缺少有效的 ${key}.percent`)
    }
    const meter: QuotaMeter = {
      key,
      label,
      percent: raw.percent,
      limited: raw.status === 'rate-limited',
    }
    const resetsAt = parseResetsAt(raw.resetsAt)
    if (resetsAt !== undefined) meter.resetsAt = resetsAt
    return meter
  })
}
