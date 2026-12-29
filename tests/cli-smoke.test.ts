import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { FAKE_SECRETS, makeDefaultCredentials, startFakeOpencode, startFakeQuota, tempDir, type FakeOpencodeHandle, type FakeQuotaHandle } from './helpers'

const ROOT = process.cwd()
const CLI = path.join(ROOT, 'dist', 'cli.mjs')
const WEB_INDEX = path.join(ROOT, 'dist', 'web', 'index.html')

describe('CLI & web build smoke', () => {
  let fakeOc: FakeOpencodeHandle
  let quota: FakeQuotaHandle
  let env: NodeJS.ProcessEnv

  beforeAll(async () => {
    if (!fs.existsSync(CLI) || !fs.existsSync(WEB_INDEX)) {
      const built = spawnSync('npm', ['run', 'build'], { cwd: ROOT, shell: process.platform === 'win32', encoding: 'utf8', timeout: 120000 })
      if (built.status !== 0) throw new Error(`build failed: ${built.stderr || built.stdout}`)
    }
    quota = await startFakeQuota()
    fakeOc = await startFakeOpencode({ credentials: makeDefaultCredentials(quota.url), envConnections: [{ integrationId: 'dth', name: 'DTH_API_KEY' }] })
    const dir = tempDir()
    env = {
      ...process.env,
      OCW_DATA_DIR: path.join(dir, 'data'),
      OCW_OPENCODE_STATE_DIR: path.join(dir, 'state'),
      OCW_OPENCODE_DATA_DIR: path.join(dir, 'opencode'),
      OCW_OPENCODE_BASE_URL: fakeOc.url,
      OCW_CONSOLE_BASE_URL: `${quota.url}/console`,
      OCW_GO_BASE_URL: quota.url,
    }
  })

  afterAll(async () => {
    await fakeOc.close()
    await quota.close()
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

  it('prints help and version', async () => {
    const help = await runCli(['--help'])
    expect(help.status).toBe(0)
    for (const cmd of ['serve', 'status', 'switch', 'watch', 'export']) expect(help.stdout).toContain(cmd)
    const version = await runCli(['--version'])
    expect(version.status).toBe(0)
    expect(version.stdout.trim()).toBe('0.1.0')
  })

  it('watch --once polls and prints status without leaking secrets', async () => {
    const res = await runCli(['watch', '--once'])
    expect(res.status, res.stderr).toBe(0)
    expect(res.stdout).toContain('OpenCode Workbench status')
    expect(res.stdout).toContain('opencode-go / Go Two')
    expect(res.stdout).toContain('monthly=96%')
    expect(res.stdout).toContain('opencode / Console OAuth')
    for (const secret of FAKE_SECRETS) expect(res.stdout).not.toContain(secret)
  })

  it('status --json reports accounts and cached snapshots', async () => {
    const res = await runCli(['status', '--json'])
    expect(res.status, res.stderr).toBe(0)
    const parsed = JSON.parse(res.stdout)
    expect(parsed.accounts.items.map((i: any) => i.credentialId)).toEqual(expect.arrayContaining(['cred-go-1', 'cred-go-2', 'env:dth:DTH_API_KEY']))
    const goTwo = parsed.quotas.items.find((i: any) => i.credentialId === 'cred-go-2')
    expect(goTwo.snapshot.meters.find((m: any) => m.key === 'monthly').percent).toBe(96)
    for (const secret of FAKE_SECRETS) expect(res.stdout).not.toContain(secret)
  })

  it('exports JSON and CSV to stdout or file', async () => {
    const json = await runCli(['export', '--format', 'json'])
    expect(json.status, json.stderr).toBe(0)
    const parsed = JSON.parse(json.stdout)
    expect(parsed.exportedAt).toEqual(expect.any(Number))
    expect(parsed.accounts.items.length).toBeGreaterThan(0)
    expect(parsed.quotas.items.length).toBeGreaterThan(0)
    expect(parsed.localUsage.label).toBe('本地统计')

    const outFile = path.join(tempDir(), 'snapshot.csv')
    const csv = await runCli(['export', '--format', 'csv', '--out', outFile])
    expect(csv.status, csv.stderr).toBe(0)
    expect(csv.stdout).toContain('Exported to')
    const content = fs.readFileSync(outFile, 'utf8')
    expect(content.split('\n')[0]).toBe('account,integration,credentialType,active,status,source,meterKey,percent,limited,resetsAt,fetchedAt,error')
    expect(content).toContain('Go Two,opencode-go,key,false,critical,official,monthly,96,false')

    const bad = await runCli(['export', '--format', 'xml'])
    expect(bad.status).not.toBe(0)
    expect(bad.stderr).toContain('--format')
  })

  it('switches account through official API path', async () => {
    const res = await runCli(['switch', 'opencode-go', 'Go Two'])
    expect(res.status, res.stderr).toBe(0)
    expect(res.stdout).toContain('Switched opencode-go to Go Two')
    expect(fakeOc.state.credentials.find((c) => c.id === 'cred-go-2')?.active).toBe(true)
    const missing = await runCli(['switch', 'opencode-go', 'No Such Account'])
    expect(missing.status).not.toBe(0)
    expect(missing.stderr).toContain('未找到账号')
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
          const m = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(stdout)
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
      const accountsRoute = await fetch(`${base}/accounts`)
      expect(accountsRoute.status).toBe(200)
      expect(await accountsRoute.text()).toContain('<div id="root"></div>')
      const health = await fetch(`${base}/api/health`)
      expect(health.status).toBe(200)
      expect((await health.json()) as any).toMatchObject({ ok: true, opencode: { connected: true } })
      const refresh = await fetch(`${base}/api/quotas/refresh`, { method: 'POST' })
      expect(refresh.status).toBe(200)
      const quotas = (await refresh.json()) as any
      expect(quotas.items.find((i: any) => i.credentialId === 'cred-go-2').snapshot.meters.find((m: any) => m.key === 'monthly').percent).toBe(96)
      const denied = await fetch(`${base}/api/health`, { headers: { origin: 'http://evil.example' } })
      expect(denied.status).toBe(403)
    } finally {
      child.kill()
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  })
})
