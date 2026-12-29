import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export interface WorkbenchConfig {
  dataDir: string
  dbPath: string
  accountsPath: string
  channelsPath: string
  authPath: string
  host: string
  port: number
  consoleBaseUrl: string
  goBaseUrl: string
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
  const envPort = process.env.OCW_PORT ? Number(process.env.OCW_PORT) : undefined
  const base: WorkbenchConfig = {
    dataDir,
    dbPath: path.join(dataDir, 'workbench.db'),
    accountsPath: path.join(dataDir, 'accounts.json'),
    channelsPath: path.join(dataDir, 'channels.json'),
    authPath: path.join(dataDir, 'auth.json'),
    host: process.env.OCW_HOST || '0.0.0.0',
    port: Number.isFinite(envPort) && envPort ? (envPort as number) : 4310,
    consoleBaseUrl: (process.env.OCW_CONSOLE_BASE_URL || 'https://opencode.ai/console').replace(/\/+$/, ''),
    goBaseUrl: (process.env.OCW_GO_BASE_URL || 'https://opencode.ai').replace(/\/+$/, ''),
    pollIntervalMs: 45000,
    httpUserAgent: 'OpenCode-Workbench/0.1',
    requestTimeoutMs: 15000,
    webDistDir: path.join(projectRoot(), 'dist', 'web'),
  }
  const merged = { ...base, ...overrides }
  if (!overrides.dbPath) merged.dbPath = path.join(merged.dataDir, 'workbench.db')
  if (!overrides.accountsPath) merged.accountsPath = path.join(merged.dataDir, 'accounts.json')
  if (!overrides.channelsPath) merged.channelsPath = path.join(merged.dataDir, 'channels.json')
  if (!overrides.authPath) merged.authPath = path.join(merged.dataDir, 'auth.json')
  return merged
}
