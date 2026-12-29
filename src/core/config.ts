import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export interface WorkbenchConfig {
  dataDir: string
  dbPath: string
  host: string
  port: number
  opencodeStateDir: string
  opencodeDataDir: string
  opencodeDbPath: string
  opencodeBaseUrl?: string
  opencodePassword?: string
  consoleBaseUrl?: string
  goBaseUrl?: string
  pollIntervalMs: number
  httpUserAgent: string
  requestTimeoutMs: number
  webDistDir: string
}

function findProjectRoot(): string {
  const starts = [path.dirname(fileURLToPath(import.meta.url)), process.cwd()]
  for (const start of starts) {
    let dir = start
    for (let i = 0; i < 8; i += 1) {
      const pkg = path.join(dir, 'package.json')
      if (existsSync(pkg)) {
        try {
          const parsed = JSON.parse(readFileSync(pkg, 'utf8'))
          if (parsed?.name === 'opencode-workbench') return dir
        } catch {
          // ignore
        }
      }
      const parent = path.dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  }
  return process.cwd()
}

export function projectRoot(): string {
  return findProjectRoot()
}

export function defaultConfig(overrides: Partial<WorkbenchConfig> = {}): WorkbenchConfig {
  const home = homedir()
  const dataDir = overrides.dataDir ?? process.env.OCW_DATA_DIR ?? path.join(home, '.local', 'share', 'opencode-workbench')
  const opencodeStateDir = overrides.opencodeStateDir ?? process.env.OCW_OPENCODE_STATE_DIR ?? path.join(home, '.local', 'state', 'opencode')
  const opencodeDataDir = overrides.opencodeDataDir ?? process.env.OCW_OPENCODE_DATA_DIR ?? path.join(home, '.local', 'share', 'opencode')
  const envPort = process.env.OCW_PORT ? Number(process.env.OCW_PORT) : undefined
  const base: WorkbenchConfig = {
    dataDir,
    dbPath: path.join(dataDir, 'workbench.db'),
    host: process.env.OCW_HOST || '127.0.0.1',
    port: Number.isFinite(envPort) && envPort ? (envPort as number) : 4310,
    opencodeStateDir,
    opencodeDataDir,
    opencodeDbPath: process.env.OCW_OPENCODE_DB_PATH || path.join(opencodeDataDir, 'opencode.db'),
    opencodeBaseUrl: process.env.OCW_OPENCODE_BASE_URL || undefined,
    opencodePassword: process.env.OCW_OPENCODE_PASSWORD || undefined,
    consoleBaseUrl: process.env.OCW_CONSOLE_BASE_URL || undefined,
    goBaseUrl: process.env.OCW_GO_BASE_URL || undefined,
    pollIntervalMs: 45000,
    httpUserAgent: 'OpenCode-Workbench/0.1',
    requestTimeoutMs: 15000,
    webDistDir: path.join(projectRoot(), 'dist', 'web'),
  }
  const merged = { ...base, ...overrides }
  if (!overrides.dbPath) merged.dbPath = path.join(merged.dataDir, 'workbench.db')
  if (!overrides.opencodeDbPath) merged.opencodeDbPath = path.join(merged.opencodeDataDir, 'opencode.db')
  return merged
}
