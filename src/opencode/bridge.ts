import { execFile, exec } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import type { WorkbenchConfig } from '../core/config'
import type { AccountRef, AdapterCredential, CredentialType } from '../core/types'
import type { Repository } from '../store/repository'

const execFileP = promisify(execFile)

export interface OpenCodeService {
  url: string
  password?: string
  version?: string
  pid?: number
}

export interface BridgeOptions {
  cliRunner?: (args: string[]) => Promise<void>
}

export class BridgeError extends Error {
  readonly status?: number
  constructor(message: string, status?: number) {
    super(message)
    this.name = 'BridgeError'
    this.status = status
  }
}

export interface DiscoveredCredential {
  credentialId: string
  integrationId: string
  label: string
  credentialType: CredentialType
  active: boolean
  credential: AdapterCredential | null
}

interface IntegrationConnection {
  type?: string
  id?: string
  label?: string
  name?: string
  method?: string
}

interface IntegrationInfo {
  id?: string
  name?: string
  connections?: IntegrationConnection[]
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

export function parseCredentialValue(raw: unknown): { credentialType: CredentialType; credential: AdapterCredential | null } {
  let v: unknown = raw
  if (typeof raw === 'string') {
    try {
      v = JSON.parse(raw)
    } catch {
      return { credentialType: 'unknown', credential: null }
    }
  }
  if (!isObject(v)) return { credentialType: 'unknown', credential: null }
  const type = v.type
  if (type === 'key' && typeof v.key === 'string') {
    return { credentialType: 'key', credential: { kind: 'key', key: v.key } }
  }
  if (type === 'oauth' && typeof v.access === 'string') {
    return {
      credentialType: 'oauth',
      credential: {
        kind: 'oauth',
        accessToken: v.access,
        refreshToken: typeof v.refresh === 'string' ? v.refresh : undefined,
        expiresAt: typeof v.expires === 'number' ? v.expires : undefined,
        metadata: isObject(v.metadata) ? v.metadata : {},
      },
    }
  }
  if (type === 'external') return { credentialType: 'external', credential: null }
  if (type === 'env' || type === 'environment') return { credentialType: 'environment', credential: null }
  return { credentialType: 'unknown', credential: null }
}

async function defaultCliRunner(args: string[]): Promise<void> {
  const cmd = process.env.OCW_OPENCODE_CLI || 'opencode'
  try {
    await execFileP(cmd, args, { timeout: 10000, windowsHide: true })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (process.platform === 'win32' && (code === 'ENOENT' || code === 'EINVAL')) {
      const line = [cmd, ...args].map((a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)).join(' ')
      await new Promise<void>((resolve, reject) => {
        exec(line, { timeout: 10000, windowsHide: true }, (err, _stdout, stderr) => {
          if (err) reject(new BridgeError(stderr?.trim() || err.message))
          else resolve()
        })
      })
      return
    }
    const message = error instanceof Error ? error.message : String(error)
    throw new BridgeError(message)
  }
}

export class OpenCodeBridge {
  private credentialCache = new Map<string, AdapterCredential | null>()
  private serviceCache: { service: OpenCodeService | null; at: number } | null = null
  private readonly cliRunner: (args: string[]) => Promise<void>

  constructor(
    private readonly config: WorkbenchConfig,
    private readonly options: BridgeOptions = {},
  ) {
    this.cliRunner = options.cliRunner ?? defaultCliRunner
  }

  private readServiceFile(): OpenCodeService | null {
    const file = path.join(this.config.opencodeStateDir, 'service.json')
    try {
      if (!fs.existsSync(file)) return null
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { url?: string; password?: string; version?: string; pid?: number }
      if (!parsed || typeof parsed.url !== 'string' || !parsed.url) return null
      return { url: parsed.url, password: parsed.password, version: parsed.version, pid: parsed.pid }
    } catch {
      return null
    }
  }

  async discoverService(): Promise<OpenCodeService | null> {
    if (this.config.opencodeBaseUrl) {
      const fileInfo = this.readServiceFile()
      return {
        url: this.config.opencodeBaseUrl.replace(/\/+$/, ''),
        password: this.config.opencodePassword ?? fileInfo?.password,
        version: fileInfo?.version,
        pid: fileInfo?.pid,
      }
    }
    const now = Date.now()
    if (this.serviceCache && now - this.serviceCache.at < 5000) return this.serviceCache.service
    let service = this.readServiceFile()
    if (!service) {
      try {
        const { stdout } = await execFileP(process.env.OCW_OPENCODE_CLI || 'opencode', ['service', 'status'], { timeout: 3000, windowsHide: true })
        const url = /(https?:\/\/[^\s]+)/.exec(stdout)?.[1]
        if (url) {
          service = {
            url: url.replace(/\/+$/, ''),
            password: process.env.OPENCODE_PASSWORD || process.env.OPENCODE_SERVER_PASSWORD,
          }
        }
      } catch {
        service = null
      }
    }
    this.serviceCache = { service, at: now }
    return service
  }

  private async request<T>(
    method: string,
    apiPath: string,
    body?: unknown,
    timeoutMs = 5000,
  ): Promise<T> {
    const service = await this.discoverService()
    if (!service) throw new BridgeError('未找到 opencode 本地服务（service.json 缺失且无法启动服务）')
    const headers: Record<string, string> = { accept: 'application/json', 'user-agent': this.config.httpUserAgent }
    if (service.password !== undefined) {
      headers.authorization = `Basic ${Buffer.from(`opencode:${service.password}`).toString('base64')}`
    }
    if (body !== undefined) headers['content-type'] = 'application/json'
    let response: Response
    try {
      response = await fetch(`${service.url.replace(/\/+$/, '')}${apiPath}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      const name = error instanceof Error ? error.name : ''
      if (name === 'TimeoutError' || name === 'AbortError') throw new BridgeError('opencode 本地服务请求超时')
      throw new BridgeError(`无法连接 opencode 本地服务: ${error instanceof Error ? error.message : String(error)}`)
    }
    const text = await response.text().catch(() => '')
    if (!response.ok) {
      let detail = ''
      try {
        const parsed = JSON.parse(text) as { message?: string; error?: string; _tag?: string }
        detail = parsed.message ?? parsed.error ?? parsed._tag ?? ''
      } catch {
        detail = text.slice(0, 160)
      }
      throw new BridgeError(`opencode API ${method} ${apiPath} 返回 ${response.status}${detail ? `：${detail}` : ''}`, response.status)
    }
    if (!text) return undefined as T
    try {
      return JSON.parse(text) as T
    } catch {
      throw new BridgeError('opencode 本地服务返回了无法解析的响应')
    }
  }

  private collectEnvAccounts(integrations: IntegrationInfo[]): DiscoveredCredential[] {
    const out: DiscoveredCredential[] = []
    for (const integration of integrations) {
      if (!integration || typeof integration.id !== 'string') continue
      for (const conn of integration.connections ?? []) {
        if (!conn || conn.type !== 'env' || typeof conn.name !== 'string') continue
        out.push({
          credentialId: `env:${integration.id}:${conn.name}`,
          integrationId: integration.id,
          label: conn.name,
          credentialType: 'environment',
          active: false,
          credential: null,
        })
      }
    }
    return out
  }

  private readDbCredentials(): DiscoveredCredential[] {
    const dbPath = this.config.opencodeDbPath
    if (!fs.existsSync(dbPath)) throw new BridgeError(`opencode.db 不存在：${dbPath}`)
    let db: Database.Database | null = null
    try {
      db = new Database(dbPath, { readonly: true, fileMustExist: true })
      const rows = db
        .prepare('SELECT id, integration_id, label, value, active FROM credential ORDER BY integration_id ASC, label ASC')
        .all() as { id: string; integration_id: string; label: string; value: string; active: number | null }[]
      return rows.map((r) => {
        const parsed = parseCredentialValue(r.value)
        return {
          credentialId: r.id,
          integrationId: r.integration_id,
          label: r.label,
          credentialType: parsed.credentialType,
          active: r.active === 1,
          credential: parsed.credential,
        }
      })
    } catch (error) {
      if (error instanceof BridgeError) throw error
      throw new BridgeError(`读取 opencode.db 失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      try {
        db?.close()
      } catch {
        // ignore
      }
    }
  }

  async syncAccounts(repo: Repository): Promise<{ accounts: AccountRef[]; source: 'api' | 'db' }> {
    let discovered: DiscoveredCredential[] = []
    let source: 'api' | 'db' = 'api'
    try {
      const credentialsResp = await this.request<{ data?: unknown[] }>('GET', '/api/credential')
      const rawList = Array.isArray(credentialsResp?.data) ? credentialsResp.data : []
      const creds: DiscoveredCredential[] = rawList.map((item) => {
        const c = item as { id?: string; integrationID?: string; label?: string; active?: boolean; value?: unknown }
        const parsed = parseCredentialValue(c.value)
        return {
          credentialId: String(c.id ?? ''),
          integrationId: String(c.integrationID ?? ''),
          label: String(c.label ?? ''),
          credentialType: parsed.credentialType,
          active: Boolean(c.active),
          credential: parsed.credential,
        }
      })
      let envs: DiscoveredCredential[] = []
      try {
        const integrationsResp = await this.request<{ data?: IntegrationInfo[] }>('GET', '/api/integration')
        envs = this.collectEnvAccounts(Array.isArray(integrationsResp?.data) ? integrationsResp.data : [])
      } catch {
        envs = []
      }
      discovered = [...creds, ...envs]
    } catch (apiError) {
      try {
        discovered = this.readDbCredentials()
        source = 'db'
      } catch (dbError) {
        throw new BridgeError(
          `无法读取 opencode 账号：API 失败（${apiError instanceof Error ? apiError.message : String(apiError)}）；DB 回退失败（${dbError instanceof Error ? dbError.message : String(dbError)}）`,
        )
      }
    }

    this.credentialCache = new Map()
    for (const item of discovered) {
      if (item.credential && item.credentialType !== 'environment') {
        this.credentialCache.set(item.credentialId, item.credential)
      }
    }
    const now = Date.now()
    const accounts = repo.upsertAccounts(
      discovered.map((d) => ({
        credentialId: d.credentialId,
        integrationId: d.integrationId,
        label: d.label,
        credentialType: d.credentialType,
        active: d.active,
        readonly: d.credentialType === 'environment',
      })),
      now,
    )
    return { accounts, source }
  }

  getCachedCredential(credentialId: string): AdapterCredential | null {
    return this.credentialCache.get(credentialId) ?? null
  }

  async checkConnection(): Promise<{ connected: boolean; baseUrl: string | null; version: string | null; error: string | null }> {
    const service = await this.discoverService()
    if (!service) {
      return { connected: false, baseUrl: null, version: null, error: '未找到 opencode 本地服务（service.json 缺失）' }
    }
    try {
      const info = await this.request<{ version?: string }>('GET', '/api/info', undefined, 2500)
      return { connected: true, baseUrl: service.url, version: info?.version ?? service.version ?? null, error: null }
    } catch (error) {
      return {
        connected: false,
        baseUrl: service.url,
        version: service.version ?? null,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async activate(credentialId: string, integrationId: string, label: string): Promise<void> {
    let apiError: unknown = null
    try {
      await this.request('POST', `/api/credential/${encodeURIComponent(credentialId)}/activate`)
      return
    } catch (error) {
      apiError = error
    }
    try {
      await this.cliRunner(['auth', 'switch', integrationId, label])
    } catch (cliError) {
      throw new BridgeError(
        `切换失败：${apiError instanceof Error ? apiError.message : String(apiError)}；降级 opencode auth switch 失败：${cliError instanceof Error ? cliError.message : String(cliError)}`,
      )
    }
  }

  async rename(credentialId: string, label: string): Promise<void> {
    await this.request('PATCH', `/api/credential/${encodeURIComponent(credentialId)}`, { label })
  }

  async remove(credentialId: string): Promise<void> {
    await this.request('DELETE', `/api/credential/${encodeURIComponent(credentialId)}`)
  }
}
