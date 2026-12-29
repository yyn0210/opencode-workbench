export type QuotaErrorKind = 'auth' | 'forbidden' | 'gateway' | 'timeout' | 'network' | 'parse' | 'http' | 'config'

export class QuotaFetchError extends Error {
  readonly kind: QuotaErrorKind
  readonly status?: number

  constructor(kind: QuotaErrorKind, message: string, status?: number) {
    super(message)
    this.name = 'QuotaFetchError'
    this.kind = kind
    this.status = status
  }
}

export function isCloudflareGateway(status: number, body: string): boolean {
  if (status !== 403 && status !== 503) return false
  return /cloudflare_error|Error 1010|error_code"?\s*:\s*1010|browser_signature_banned|Access denied/i.test(body)
}

export function apiKeyExpired(body: string): boolean {
  return /api_key_expired|ApiKeyExpired/i.test(body)
}

export function authErrorMessage(raw: string): string {
  if (apiKeyExpired(raw)) return '凭证失效（API key 已过期，需重新登录或更换密钥）'
  return '凭证失效（需重新登录或更换密钥）'
}
