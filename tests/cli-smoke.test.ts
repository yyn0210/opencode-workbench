import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { FAKE_SECRETS, startFakeConsoleApi, tempDir, type FakeConsoleHandle } from './helpers'

const ROOT = process.cwd()
const CLI = path.join(ROOT, 'dist', 'cli.mjs')
const WEB_INDEX = path.join(ROOT, 'dist', 'web', 'index.html')

describe('CLI & web build smoke (Console API key mode)', () => {
  let fake: FakeConsoleHandle
  let env: NodeJS.ProcessEnv

  beforeAll(async () => {
    if (!fs.existsSync(CLI) || !fs.existsSync(WEB_INDEX)) {
      const built = await new Promise<number | null>((resolve) => {
        const child = spawn('npm', ['run', 'build'], { cwd: ROOT, shell: process.platform === 'win32', stdio: 'ignore' })
        child.on('close', (code) => resolve(code))
      })
      if (built !== 0) throw new Error('build failed')
    }
    fake = await startFakeConsoleApi()
    const dir = tempDir()
    env = {
      ...process.env,
      OCW_DATA_DIR: path.join(dir, 'data'),
      OCW_HOST: '0.0.0.0',
      OCW_CONSOLE_BASE_URL: `${fake.url}/console`,
      OCW_GO_BASE_URL: fake.url,
      OCW_CONSOLE_ACCOUNTS: JSON.stringify([{ name: '主账号', apiKey: 'readonly-key-1' }]),
    }
  })

  afterAll(async () => {
    await fake.close()
  })

  function runCli(args: string[], extraEnv: Record<string, string> = {}): Promise<{ status: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [CLI, ...args], { cwd: ROOT, env: { ...env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (d) => (stdout += String(d)))
      child.stderr.on('data', (d) => (stderr += String(d)))
      const timer = setTimeout(() => child.kill(), 30000)
      child.on('close', (code) => {
        clearTimeout(timer)
        resolve({ status: code, stdout, stderr })
      })
    })
  }

  it('prints help and version (no local switch command)', async () => {
    const help = await runCli(['--help'])
    expect(help.status).toBe(0)
    for (const cmd of ['serve', 'status', 'watch', 'export', 'reset-auth']) expect(help.stdout).toContain(cmd)
    expect(help.stdout).toContain('OCW_CONSOLE_ACCOUNTS')
    expect(help.stdout).toContain('0.0.0.0:4310')
    expect(help.stdout).not.toContain('switch  ')
    const version = await runCli(['--version'])
    expect(version.status).toBe(0)
    expect(version.stdout.trim()).toBe('0.2.0')
    const switchCmd = await runCli(['switch', 'x', 'y'])
    expect(switchCmd.status).not.toBe(0)
  })

  it('watch --once polls Console REST API and prints workspace/meter status without leaking keys', async () => {
    const res = await runCli(['watch', '--once'])
    expect(res.status, res.stderr).toBe(0)
    expect(res.stdout).toContain('OpenCode Workbench status')
    expect(res.stdout).toContain('主账号')
    expect(res.stdout).toContain('monthly=30%')
    expect(res.stdout).toContain('budget:b1=36%')
    for (const secret of FAKE_SECRETS) expect(res.stdout).not.toContain(secret)
  })

  it('status --json reports accounts with workspace metadata and cached snapshots', async () => {
    const res = await runCli(['status', '--json'])
    expect(res.status, res.stderr).toBe(0)
    const parsed = JSON.parse(res.stdout)
    expect(parsed.accounts.items).toHaveLength(1)
    expect(parsed.accounts.items[0]).toMatchObject({
      name: '主账号',
      label: '主账号',
      workspaceId: 'wrk_one',
      identity: 'one@example.com',
      keyPrefix: 'oc_sk_one',
      source: 'env',
    })
    const item = parsed.quotas.items[0]
    expect(item.snapshot.meters.find((m: any) => m.key === 'monthly').percent).toBe(30)
    for (const secret of FAKE_SECRETS) expect(res.stdout).not.toContain(secret)
  })

  it('exports JSON (accounts/quotas/usage) and CSV', async () => {
    const json = await runCli(['export', '--format', 'json'])
    expect(json.status, json.stderr).toBe(0)
    const parsed = JSON.parse(json.stdout)
    expect(parsed.exportedAt).toEqual(expect.any(Number))
    expect(parsed.accounts.items).toHaveLength(1)
    expect(parsed.quotas.items).toHaveLength(1)
    expect(parsed.usage.label).toBe('官方用量')
    expect(parsed.usage.range).toBe('7d')
    expect(parsed.usage.totals.requests).toBe(17)
    for (const secret of FAKE_SECRETS) expect(json.stdout).not.toContain(secret)

    const outFile = path.join(tempDir(), 'snapshot.csv')
    const csv = await runCli(['export', '--format', 'csv', '--out', outFile])
    expect(csv.status, csv.stderr).toBe(0)
    expect(csv.stdout).toContain('Exported to')
    const content = fs.readFileSync(outFile, 'utf8')
    expect(content.split('\n')[0]).toBe('account,workspace,identity,status,source,meterKey,percent,limited,resetsAt,fetchedAt,error')
    expect(content).toContain('主账号,Workspace One,one@example.com,healthy,official,monthly,30,false')

    const bad = await runCli(['export', '--format', 'xml'])
    expect(bad.status).not.toBe(0)
    expect(bad.stderr).toContain('--format')
  })

  it('reset-auth removes auth.json and reports missing credentials', async () => {
    const emptyDir = path.join(tempDir(), 'reset-data')
    const missing = await runCli(['reset-auth', '--data-dir', emptyDir])
    expect(missing.status, missing.stderr).toBe(0)
    expect(missing.stdout).toContain('No login credentials found')
    const authDir = tempDir()
    const authFile = path.join(authDir, 'auth.json')
    fs.writeFileSync(authFile, JSON.stringify({ version: 1, username: 'admin' }), 'utf8')
    const removed = await runCli(['reset-auth', '--data-dir', authDir])
    expect(removed.status, removed.stderr).toBe(0)
    expect(removed.stdout).toContain('Login credentials removed')
    expect(fs.existsSync(authFile)).toBe(false)
  })

  it('serves built web UI, SPA fallback, static assets and API', async () => {
    const child = spawn(process.execPath, [CLI, 'serve', '--port', '0'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += String(d)))
    child.stderr.on('data', (d) => (stderr += String(d)))
    try {
      const port = await new Promise<number>((resolve, reject) => {
        const started = Date.now()
        const timer = setInterval(() => {
          const m = /listening on http:\/\/0\.0\.0\.0:(\d+)/.exec(stdout)
          if (m) {
            clearInterval(timer)
            resolve(Number(m[1]))
          } else if (Date.now() - started > 10000) {
            clearInterval(timer)
            reject(new Error(`server did not start; stdout=${stdout} stderr=${stderr}`))
          }
        }, 50)
      })
      const base = `http://127.0.0.1:${port}`
      const index = await fetch(`${base}/`)
      expect(index.status).toBe(200)
      const html = await index.text()
      expect(html).toContain('<div id="root"></div>')
      const scriptMatch = /src="([^"]+\.js)"/.exec(html)
      expect(scriptMatch).not.toBeNull()
      const asset = await fetch(`${base}${scriptMatch![1]}`)
      expect(asset.status).toBe(200)
      expect(asset.headers.get('content-type')).toContain('javascript')
      const assetText = await asset.text()
      expect(assetText).toContain('通知渠道')
      expect(assetText).toContain('用于告警')
      expect(assetText).toContain('创建管理员')
      expect(assetText).toContain('退出登录')
      expect(assetText).toContain('记住我')
      expect(assetText).toContain('登录账号')
      expect(assetText).toContain('保存账号修改')
      expect(assetText).toContain('ocw:user-updated')
      const accountsRoute = await fetch(`${base}/accounts`)
      expect(accountsRoute.status).toBe(200)
      expect(await accountsRoute.text()).toContain('<div id="root"></div>')
      const notificationsRoute = await fetch(`${base}/notifications`)
      expect(notificationsRoute.status).toBe(200)
      expect(await notificationsRoute.text()).toContain('<div id="root"></div>')
      const health = await fetch(`${base}/api/health`)
      expect(health.status).toBe(200)
      const healthJson = (await health.json()) as any
      expect(healthJson).toMatchObject({ ok: true, version: '0.1.0' })
      expect(healthJson.mode).toBeUndefined()
      expect(healthJson.accounts).toBeUndefined()
      const unauthAccounts = await fetch(`${base}/api/accounts`)
      expect(unauthAccounts.status).toBe(401)
      const unauthRefresh = await fetch(`${base}/api/quotas/refresh`, { method: 'POST' })
      expect(unauthRefresh.status).toBe(401)

      const setupRes = await fetch(`${base}/api/auth/setup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'secret-password-123' }),
      })
      expect(setupRes.status).toBe(200)
      const cookie = (setupRes.headers.get('set-cookie') ?? '').split(';')[0]
      expect(cookie).toMatch(/^ocw_session=/)
      const status = (await (await fetch(`${base}/api/auth/status`, { headers: { cookie } })).json()) as any
      expect(status).toMatchObject({ requiresSetup: false, authenticated: true, username: 'admin' })
      const authHealth = (await (await fetch(`${base}/api/health`, { headers: { cookie } })).json()) as any
      expect(authHealth).toMatchObject({ ok: true, mode: 'console-api-key' })

      const refresh = await fetch(`${base}/api/quotas/refresh`, { method: 'POST', headers: { cookie } })
      expect(refresh.status).toBe(200)
      const quotas = (await refresh.json()) as any
      expect(quotas.items[0].snapshot.meters.find((m: any) => m.key === 'monthly').percent).toBe(30)
      const denied = await fetch(`${base}/api/health`, { headers: { origin: 'http://evil.example' } })
      expect(denied.status).toBe(403)
    } finally {
      child.kill()
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  })
})
