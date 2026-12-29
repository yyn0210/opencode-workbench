#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { defaultConfig, type WorkbenchConfig } from '../core/config'
import { AuthStore } from '../auth/store'
import { createWorkbench, type Workbench } from '../server/workbench'
import { startWorkbenchServer } from '../server/start'
import { accountsResponse, quotasResponse, type QuotasResponse } from '../server/views'

const VERSION = '0.2.0'

interface ParsedArgs {
  flags: Record<string, string | boolean>
  positionals: string[]
}

function parseArgs(argv: string[], valueFlags: string[]): ParsedArgs {
  const flags: Record<string, string | boolean> = {}
  const positionals: string[] = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=')
      const name = eq > -1 ? arg.slice(2, eq) : arg.slice(2)
      if (eq > -1) {
        flags[name] = arg.slice(eq + 1)
      } else if (valueFlags.includes(name)) {
        const next = argv[i + 1]
        if (next === undefined) throw new Error(`缺少参数值：--${name}`)
        flags[name] = next
        i += 1
      } else {
        flags[name] = true
      }
    } else if (arg === '-h') {
      flags.help = true
    } else if (arg === '-v') {
      flags.version = true
    } else {
      positionals.push(arg)
    }
  }
  return { flags, positionals }
}

function makeConfig(flags: Record<string, string | boolean>): WorkbenchConfig {
  const dataDir = typeof flags['data-dir'] === 'string' ? flags['data-dir'] : undefined
  const overrides: Partial<WorkbenchConfig> = {}
  if (dataDir) overrides.dataDir = path.resolve(dataDir)
  if (typeof flags.port === 'string') {
    const port = Number(flags.port)
    if (!Number.isFinite(port) || port < 0 || port > 65535) throw new Error('--port 必须是 0–65535 的整数')
    overrides.port = port
  }
  if (typeof flags.host === 'string') overrides.host = flags.host
  return defaultConfig(overrides)
}

function viewDeps(wb: Workbench) {
  return { repo: wb.repo, registry: wb.registry, poller: wb.poller, notifications: wb.notifications }
}

function statusLine(quotas: QuotasResponse): string {
  const rows: string[] = []
  rows.push('OpenCode Workbench status')
  if (quotas.items.length === 0) {
    rows.push('- 未配置账号（通过 Web 账号页添加，或设置 OCW_CONSOLE_ACCOUNTS / OCW_CONSOLE_API_KEY / OCW_CONSOLE_API_KEYS）')
    return rows.join('\n')
  }
  for (const item of quotas.items) {
    const snap = item.snapshot
    const who = [item.workspaceName, item.identity, item.keyPrefix].filter(Boolean).join(' · ') || item.credentialId
    if (!snap) {
      rows.push(`- ${item.label} [${who}] 尚未拉取${item.lastError ? `（账号校验：${item.lastError}）` : ''}`)
      continue
    }
    const meters = snap.meters
      .map((m) => `${m.key}=${Math.round(m.percent * 10) / 10}%${m.limited ? ' (limited)' : ''}`)
      .join(' ')
    rows.push(
      `- ${item.label} [${who}] [${snap.status}] ${meters || '无 meter'} @ ${new Date(snap.fetchedAt).toISOString()}${snap.error ? ` error=${snap.error}` : ''}`,
    )
  }
  return rows.join('\n')
}

function csvEscape(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value)
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

async function cmdServe(flags: Record<string, string | boolean>): Promise<void> {
  const config = makeConfig(flags)
  const running = await startWorkbenchServer(config)
  process.stdout.write(`OpenCode Workbench listening on ${running.url}\n`)
  process.stdout.write('Press Ctrl+C to stop.\n')
  await new Promise<void>((resolve) => {
    const shutdown = () => {
      void running.close().finally(resolve)
    }
    process.once('SIGINT', shutdown)
    process.once('SIGTERM', shutdown)
  })
}

async function cmdStatus(flags: Record<string, string | boolean>): Promise<void> {
  const wb = createWorkbench({ config: makeConfig(flags) })
  try {
    try {
      await wb.accounts.syncAll()
    } catch {
      // fall back to stored accounts
    }
    const quotas = quotasResponse(viewDeps(wb))
    if (flags.json) {
      process.stdout.write(
        `${JSON.stringify({ accounts: accountsResponse(wb.repo), quotas }, null, 2)}\n`,
      )
    } else {
      process.stdout.write(`${statusLine(quotas)}\n`)
    }
  } finally {
    await wb.close()
  }
}

async function cmdWatch(flags: Record<string, string | boolean>): Promise<void> {
  const wb = createWorkbench({ config: makeConfig(flags) })
  const once = flags.once === true
  const intervalSec = typeof flags.interval === 'string' ? Number(flags.interval) : 5
  const intervalMs = Number.isFinite(intervalSec) && intervalSec > 0 ? intervalSec * 1000 : 5000
  try {
    for (;;) {
      await wb.poller.refreshNow().catch(() => undefined)
      const quotas = quotasResponse(viewDeps(wb))
      process.stdout.write(`${statusLine(quotas)}\n`)
      if (once) break
      await new Promise((resolve) => setTimeout(resolve, intervalMs))
    }
  } finally {
    await wb.close()
  }
}

async function cmdResetAuth(flags: Record<string, string | boolean>): Promise<void> {
  const config = makeConfig(flags)
  const store = new AuthStore(config.authPath)
  const removed = store.remove()
  if (removed) {
    process.stdout.write(`Login credentials removed: ${config.authPath}\n`)
    process.stdout.write('Restart the service and open the web UI to create a new administrator account.\n')
  } else {
    process.stdout.write(`No login credentials found at ${config.authPath}\n`)
  }
}

async function cmdExport(flags: Record<string, string | boolean>): Promise<void> {
  const format = typeof flags.format === 'string' ? flags.format.toLowerCase() : 'json'
  if (format !== 'json' && format !== 'csv') throw new Error('--format 必须是 json 或 csv')
  const wb = createWorkbench({ config: makeConfig(flags) })
  try {
    try {
      await wb.accounts.syncAll()
    } catch {
      // continue with stored data
    }
    const quotas = quotasResponse(viewDeps(wb))
    const accounts = accountsResponse(wb.repo)
    const usage = await wb.aggregateUsage('7d')
    let output: string
    if (format === 'json') {
      output = JSON.stringify({ exportedAt: Date.now(), accounts, quotas, usage }, null, 2)
    } else {
      const lines = ['account,workspace,identity,status,source,meterKey,percent,limited,resetsAt,fetchedAt,error']
      for (const item of quotas.items) {
        const snap = item.snapshot
        if (!snap) {
          lines.push(
            [item.label, item.workspaceName ?? '', item.identity ?? '', 'no-snapshot', '', '', '', '', '', '', ''].map(csvEscape).join(','),
          )
          continue
        }
        if (snap.meters.length === 0) {
          lines.push(
            [item.label, item.workspaceName ?? '', item.identity ?? '', snap.status, snap.source, '', '', '', '', snap.fetchedAt, snap.error ?? '']
              .map(csvEscape)
              .join(','),
          )
          continue
        }
        for (const meter of snap.meters) {
          lines.push(
            [
              item.label,
              item.workspaceName ?? '',
              item.identity ?? '',
              snap.status,
              snap.source,
              meter.key,
              meter.percent,
              meter.limited,
              meter.resetsAt ?? '',
              snap.fetchedAt,
              snap.error ?? '',
            ]
              .map(csvEscape)
              .join(','),
          )
        }
      }
      output = `${lines.join('\n')}\n`
    }
    if (typeof flags.out === 'string') {
      const outPath = path.resolve(flags.out)
      fs.mkdirSync(path.dirname(outPath), { recursive: true })
      fs.writeFileSync(outPath, output, 'utf8')
      process.stdout.write(`Exported to ${outPath}\n`)
    } else {
      process.stdout.write(output)
    }
  } finally {
    await wb.close()
  }
}

const HELP = `OpenCode Workbench CLI ${VERSION}

Usage: ocw <command> [options]

Commands:
  serve   Start the web console + API (default http://0.0.0.0:4310)
          The first visit asks you to create an administrator username and password.
          Options: --host <host> --port <port> --data-dir <dir>
  status  Show configured Console API key accounts and latest quota snapshots
          Options: --json --data-dir <dir>
  watch   Poll and print quota status in the terminal
          Options: --once --interval <seconds> --data-dir <dir>
  export  Export accounts, latest snapshots and 7d official usage
          Options: --format json|csv --out <file> --data-dir <dir>
  reset-auth  Remove login credentials so the next visit can create a new administrator
          Options: --data-dir <dir>

Remote access:
  serve listens on 0.0.0.0:4310 by default so you can log in from a remote browser.
  Use --host 127.0.0.1 or OCW_HOST=127.0.0.1 to restrict access to this machine.

Accounts:
  Configure one or more named OpenCode Console read-only API keys via the Web UI
  (Accounts page) or environment variables:
    OCW_CONSOLE_ACCOUNTS='[{"name":"主力账号","apiKey":"oc_sk_..."},...]'
    OCW_CONSOLE_ACCOUNTS="主力账号=oc_sk_..."   (one per line)
    OCW_CONSOLE_API_KEY=<key>
    OCW_CONSOLE_API_KEYS=<key1,key2>  (or JSON array; names fall back to workspace)

Global options:
  -h, --help     Show help
  -v, --version  Show version
`

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h' || argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(HELP)
    return
  }
  if (argv[0] === '--version' || argv[0] === '-v') {
    process.stdout.write(`${VERSION}\n`)
    return
  }
  const command = argv[0]
  const rest = argv.slice(1)
  switch (command) {
    case 'serve':
      await cmdServe(parseArgs(rest, ['host', 'port', 'data-dir']).flags)
      break
    case 'status':
      await cmdStatus(parseArgs(rest, ['data-dir']).flags)
      break
    case 'watch':
      await cmdWatch(parseArgs(rest, ['data-dir', 'interval']).flags)
      break
    case 'export':
      await cmdExport(parseArgs(rest, ['format', 'out', 'data-dir']).flags)
      break
    case 'reset-auth':
      await cmdResetAuth(parseArgs(rest, ['data-dir']).flags)
      break
    default:
      throw new Error(`未知命令：${command}。运行 ocw --help 查看用法。`)
  }
}

main().catch((error) => {
  process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
