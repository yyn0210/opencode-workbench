#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { defaultConfig, type WorkbenchConfig } from '../core/config'
import { createWorkbench, type Workbench } from '../server/workbench'
import { startWorkbenchServer } from '../server/start'
import { accountsResponse, quotasResponse, type QuotasResponse } from '../server/views'

const VERSION = '0.1.0'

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
  return { repo: wb.repo, bridge: wb.bridge, registry: wb.registry, poller: wb.poller }
}

function statusLine(quotas: QuotasResponse): string {
  const rows: string[] = []
  rows.push('OpenCode Workbench status')
  for (const item of quotas.items) {
    const snap = item.snapshot
    const flags = [item.active ? 'active' : '', item.supported ? '' : 'unsupported', item.stale ? 'stale' : '']
      .filter(Boolean)
      .join(',')
    if (!snap) {
      rows.push(`- ${item.integrationId} / ${item.label} [${flags || 'no-snapshot'}] 尚未拉取${item.supported ? '' : '（无官方额度接口）'}`)
      continue
    }
    const meters = snap.meters.map((m) => `${m.key}=${m.percent}%${m.limited ? ' (limited)' : ''}`).join(' ')
    rows.push(
      `- ${item.integrationId} / ${item.label} [${snap.status}${flags ? ',' + flags : ''}] ${meters || '无 meter'} @ ${new Date(snap.fetchedAt).toISOString()}${snap.error ? ` error=${snap.error}` : ''}`,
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
      await wb.bridge.syncAccounts(wb.repo)
    } catch {
      // fall back to stored accounts
    }
    const quotas = quotasResponse(viewDeps(wb))
    if (flags.json) {
      process.stdout.write(`${JSON.stringify({ accounts: accountsResponse(wb.repo), quotas }, null, 2)}\n`)
    } else {
      process.stdout.write(`${statusLine(quotas)}\n`)
    }
  } finally {
    await wb.close()
  }
}

async function cmdSwitch(args: ParsedArgs): Promise<void> {
  const [integration, target] = args.positionals
  if (!integration || !target) throw new Error('用法：ocw switch <integration> <label|credentialId>')
  const wb = createWorkbench({ config: makeConfig(args.flags) })
  try {
    await wb.bridge.syncAccounts(wb.repo)
    const accounts = wb.repo.listAccounts()
    const account = accounts.find((a) => a.integrationId === integration && (a.credentialId === target || a.label === target))
    if (!account) throw new Error(`未找到账号：${integration} / ${target}`)
    if (account.readonly || account.credentialType === 'environment') throw new Error('environment 类型账号为只读，不能切换')
    await wb.bridge.activate(account.credentialId, account.integrationId, account.label)
    process.stdout.write(`Switched ${integration} to ${account.label} (${account.credentialId})\n`)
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

async function cmdExport(flags: Record<string, string | boolean>): Promise<void> {
  const format = typeof flags.format === 'string' ? flags.format.toLowerCase() : 'json'
  if (format !== 'json' && format !== 'csv') throw new Error('--format 必须是 json 或 csv')
  const wb = createWorkbench({ config: makeConfig(flags) })
  try {
    try {
      await wb.bridge.syncAccounts(wb.repo)
    } catch {
      // continue with stored data
    }
    const quotas = quotasResponse(viewDeps(wb))
    const accounts = accountsResponse(wb.repo)
    const localUsage = wb.aggregateLocalUsage('7d')
    let output: string
    if (format === 'json') {
      output = JSON.stringify({ exportedAt: Date.now(), accounts, quotas, localUsage }, null, 2)
    } else {
      const lines = ['account,integration,credentialType,active,status,source,meterKey,percent,limited,resetsAt,fetchedAt,error']
      for (const item of quotas.items) {
        const snap = item.snapshot
        if (!snap) {
          lines.push(
            [item.label, item.integrationId, item.credentialType, item.active, 'no-snapshot', '', '', '', '', '', '', ''].map(csvEscape).join(','),
          )
          continue
        }
        if (snap.meters.length === 0) {
          lines.push(
            [item.label, item.integrationId, item.credentialType, item.active, snap.status, snap.source, '', '', '', '', snap.fetchedAt, snap.error ?? '']
              .map(csvEscape)
              .join(','),
          )
          continue
        }
        for (const meter of snap.meters) {
          lines.push(
            [
              item.label,
              item.integrationId,
              item.credentialType,
              item.active,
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
  serve   Start the local web console + API (default http://127.0.0.1:4310)
          Options: --host <host> --port <port> --data-dir <dir>
  status  Show discovered accounts and latest quota snapshots
          Options: --json --data-dir <dir>
  switch  Switch the active account for an integration via opencode
          Usage: ocw switch <integration> <label|credentialId> [--data-dir <dir>]
  watch   Poll and print quota status in the terminal
          Options: --once --interval <seconds> --data-dir <dir>
  export  Export current accounts and latest snapshots
          Options: --format json|csv --out <file> --data-dir <dir>

Global options:
  -h, --help     Show help
  -v, --version  Show version
`

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h' || argv.includes('--help') || argv.includes('-h')) {
    const maybeCommand = argv[0]
    if (maybeCommand && ['serve', 'status', 'switch', 'watch', 'export'].includes(maybeCommand) && argv.length > 1) {
      process.stdout.write(`${HELP}\n`)
      return
    }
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
    case 'switch':
      await cmdSwitch(parseArgs(rest, ['data-dir']))
      break
    case 'watch':
      await cmdWatch(parseArgs(rest, ['data-dir', 'interval']).flags)
      break
    case 'export':
      await cmdExport(parseArgs(rest, ['format', 'out', 'data-dir']).flags)
      break
    default:
      throw new Error(`未知命令：${command}。运行 ocw --help 查看用法。`)
  }
}

main().catch((error) => {
  process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
