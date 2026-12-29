import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

export interface StoredAccount {
  id: string
  name: string
  apiKey: string
  createdAt: number
  source: 'file' | 'env'
}

export interface FileAccount {
  id: string
  name: string
  apiKey: string
  createdAt: number
}

export interface NamedEnvAccount {
  name: string
  apiKey: string
}

export function envAccountId(apiKey: string): string {
  return `env_${createHash('sha256').update(apiKey).digest('hex').slice(0, 12)}`
}

function pushKey(keys: NamedEnvAccount[], name: string, apiKey: string): void {
  const key = apiKey.trim()
  if (!key) return
  if (keys.some((k) => k.apiKey === key)) return
  keys.push({ name: name.trim(), apiKey: key })
}

/**
 * Parses environment-provided accounts:
 *  - OCW_CONSOLE_ACCOUNTS: JSON array [{name, apiKey|key}] or lines "name=apiKey"
 *  - OCW_CONSOLE_API_KEYS: comma/newline separated keys (or JSON array of strings)
 *  - OCW_CONSOLE_API_KEY: single key
 */
export function parseNamedEnvAccounts(env: NodeJS.ProcessEnv = process.env): NamedEnvAccount[] {
  const out: NamedEnvAccount[] = []
  const accountsRaw = env.OCW_CONSOLE_ACCOUNTS
  if (accountsRaw && accountsRaw.trim()) {
    const trimmed = accountsRaw.trim()
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (!item || typeof item !== 'object') continue
            const r = item as Record<string, unknown>
            const apiKey = typeof r.apiKey === 'string' ? r.apiKey : typeof r.key === 'string' ? r.key : ''
            const name = typeof r.name === 'string' ? r.name : typeof r.label === 'string' ? r.label : ''
            if (apiKey) pushKey(out, name, apiKey)
          }
        }
      } catch {
        // ignore malformed JSON
      }
    } else {
      for (const line of trimmed.split(/\r?\n/)) {
        const entry = line.trim()
        if (!entry) continue
        const eq = entry.indexOf('=')
        if (eq > 0) pushKey(out, entry.slice(0, eq), entry.slice(eq + 1))
        else pushKey(out, '', entry)
      }
    }
  }
  const raw = env.OCW_CONSOLE_API_KEYS
  if (raw && raw.trim()) {
    const trimmed = raw.trim()
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (typeof item === 'string') pushKey(out, '', item)
          }
        }
      } catch {
        // ignore
      }
    } else {
      for (const part of trimmed.split(/[\s,;]+/)) pushKey(out, '', part)
    }
  }
  const single = env.OCW_CONSOLE_API_KEY
  if (single && single.trim()) pushKey(out, '', single)
  return out
}

export function parseEnvKeys(env: NodeJS.ProcessEnv = process.env): string[] {
  return parseNamedEnvAccounts(env).map((a) => a.apiKey)
}

/**
 * Local store for configured Console API keys.
 * File entries live in `<dataDir>/accounts.json` (mode 0600 on POSIX).
 * Environment-provided accounts are merged read-only.
 */
export class AccountStore {
  constructor(
    private readonly filePath: string,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  private readFileEntries(): FileAccount[] {
    if (!fs.existsSync(this.filePath)) return []
    let parsed: unknown
    try {
      parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
    } catch (error) {
      throw new Error(`accounts.json 解析失败：${error instanceof Error ? error.message : String(error)}`)
    }
    const accounts = (parsed as { accounts?: unknown })?.accounts
    if (!Array.isArray(accounts)) return []
    const out: FileAccount[] = []
    for (const raw of accounts) {
      if (!raw || typeof raw !== 'object') continue
      const r = raw as Record<string, unknown>
      if (typeof r.id !== 'string' || typeof r.apiKey !== 'string' || !r.id || !r.apiKey) continue
      const name = typeof r.name === 'string' ? r.name : typeof r.label === 'string' ? r.label : ''
      out.push({
        id: r.id,
        name,
        apiKey: r.apiKey,
        createdAt: typeof r.createdAt === 'number' ? r.createdAt : 0,
      })
    }
    return out
  }

  load(): StoredAccount[] {
    const fileEntries: StoredAccount[] = this.readFileEntries().map((e) => ({ ...e, source: 'file' as const }))
    const seenKeys = new Set(fileEntries.map((e) => e.apiKey))
    const seenIds = new Set(fileEntries.map((e) => e.id))
    const out: StoredAccount[] = [...fileEntries]
    let index = 0
    for (const account of parseNamedEnvAccounts(this.env)) {
      index += 1
      if (seenKeys.has(account.apiKey)) continue
      seenKeys.add(account.apiKey)
      let id = envAccountId(account.apiKey)
      while (seenIds.has(id)) id = `${id}_${index}`
      seenIds.add(id)
      out.push({ id, name: account.name, apiKey: account.apiKey, createdAt: 0, source: 'env' })
    }
    return out
  }

  private writeFile(accounts: FileAccount[]): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, accounts }, null, 2), { encoding: 'utf8', mode: 0o600 })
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

  add(entry: FileAccount): void {
    const file = this.readFileEntries()
    file.push(entry)
    this.writeFile(file)
  }

  updateName(id: string, name: string): boolean {
    const file = this.readFileEntries()
    const target = file.find((e) => e.id === id)
    if (!target) return false
    target.name = name
    this.writeFile(file)
    return true
  }

  remove(id: string): boolean {
    const file = this.readFileEntries()
    const next = file.filter((e) => e.id !== id)
    if (next.length === file.length) return false
    this.writeFile(next)
    return true
  }
}
