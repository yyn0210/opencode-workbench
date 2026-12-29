import fs from 'node:fs'
import path from 'node:path'

export interface AuthRecord {
  version: 1
  username: string
  passwordHash: string
  sessionSecret: string
  passwordVersion: number
  createdAt: number
  passwordChangedAt: number
}

/**
 * Local store for the workbench login credentials.
 * Lives in `<dataDir>/auth.json` (mode 0600 on POSIX, atomic rename).
 * No plaintext password is ever stored.
 */
export class AuthStore {
  constructor(private readonly filePath: string) {}

  exists(): boolean {
    return fs.existsSync(this.filePath)
  }

  read(): AuthRecord | null {
    if (!fs.existsSync(this.filePath)) return null
    let parsed: unknown
    try {
      parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
    } catch (error) {
      throw new Error(`auth.json 解析失败：${error instanceof Error ? error.message : String(error)}`)
    }
    if (!parsed || typeof parsed !== 'object') return null
    const r = parsed as Record<string, unknown>
    if (typeof r.username !== 'string' || !r.username) return null
    if (typeof r.passwordHash !== 'string' || !r.passwordHash) return null
    if (typeof r.sessionSecret !== 'string' || !r.sessionSecret) return null
    return {
      version: 1,
      username: r.username,
      passwordHash: r.passwordHash,
      sessionSecret: r.sessionSecret,
      passwordVersion: typeof r.passwordVersion === 'number' && Number.isFinite(r.passwordVersion) ? r.passwordVersion : 1,
      createdAt: typeof r.createdAt === 'number' ? r.createdAt : 0,
      passwordChangedAt: typeof r.passwordChangedAt === 'number' ? r.passwordChangedAt : 0,
    }
  }

  write(record: AuthRecord): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ ...record, version: 1 }, null, 2), { encoding: 'utf8', mode: 0o600 })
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

  remove(): boolean {
    try {
      fs.unlinkSync(this.filePath)
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return false
      throw error
    }
  }
}
