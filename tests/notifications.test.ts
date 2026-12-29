import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { defaultConfig } from '../src/core/config'
import type { AlertEventRecord, EmailChannelConfig, WecomChannelConfig } from '../src/core/types'
import { NotificationChannelStore } from '../src/notifications/store'
import { NotificationService, type NotificationServiceOptions } from '../src/notifications/service'
import { NotificationChannelError, type RenderedMessage } from '../src/notifications/types'
import { createWorkbench, type Workbench } from '../src/server/workbench'
import { openDb } from '../src/store/db'
import { Repository } from '../src/store/repository'
import {
  createTestAdmin,
  decodeMailRaw,
  startFakeConsoleApi,
  startFakeSmtpServer,
  startFakeWecomApi,
  tempDir,
  writeAccountsConfig,
} from './helpers'

const CONFIRM = { 'x-ocw-confirm': 'true' }

const EMAIL_CONFIG = {
  host: 'smtp.example.com',
  port: 587,
  secure: false,
  username: 'user@example.com',
  password: 'smtp-secret-pass-1',
  from: 'workbench@example.com',
  to: ['ops@example.com'],
}

function makeAlert(over: Partial<AlertEventRecord> = {}): AlertEventRecord {
  return {
    id: 1,
    ruleId: 1,
    credentialId: 'cred-1',
    meterKey: 'monthly',
    severity: 'critical',
    threshold: 95,
    value: 96,
    source: 'official',
    triggeredAt: 1_700_000_000_000,
    resetAt: 1_700_100_000_000,
    windowKey: 'monthly:1700100000000',
    ...over,
  }
}

function makeService(
  opts: {
    sendEmail?: NotificationServiceOptions['sendEmail']
    sendWecom?: NotificationServiceOptions['sendWecom']
    now?: () => number
  } = {},
) {
  const dir = tempDir()
  const db = openDb(path.join(dir, 'workbench.db'))
  const repo = new Repository(db)
  repo.ensureDefaults()
  repo.upsertAccounts(
    [{ credentialId: 'cred-1', integrationId: 'opencode', label: 'Go One', credentialType: 'key', active: true, readonly: false }],
    1,
  )
  const events: { type: string; data: Record<string, unknown> }[] = []
  const store = new NotificationChannelStore(path.join(dir, 'channels.json'))
  const calls: { channelType: 'email' | 'wecom'; config: any; message: RenderedMessage }[] = []
  const service = new NotificationService({
    repo,
    store,
    events: {
      emit: (type, data) => {
        events.push({ type, data })
      },
    },
    now: opts.now,
    sendEmail: async (config, message) => {
      calls.push({ channelType: 'email', config, message })
      if (opts.sendEmail) await opts.sendEmail(config, message)
    },
    sendWecom: async (config, message) => {
      calls.push({ channelType: 'wecom', config, message })
      if (opts.sendWecom) await opts.sendWecom(config, message)
    },
  })
  return { dir, db, repo, store, service, events, calls, filePath: path.join(dir, 'channels.json') }
}

async function call(
  wb: Workbench,
  method: string,
  urlPath: string,
  opts: { body?: unknown; headers?: Record<string, string> } = {},
) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await wb.app.fetch(
    new Request(`http://127.0.0.1:4310${urlPath}`, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    }),
  )
  const text = await res.text()
  let json: any = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: res.status, json, text, headers: res.headers }
}

async function setupIntegration(options: {
  smtpAuth?: { user: string; pass: string }
  wecomKey?: string
} = {}) {
  const dir = tempDir()
  const dataDir = path.join(dir, 'data')
  const fakeConsole = await startFakeConsoleApi()
  const smtp = await startFakeSmtpServer({ auth: options.smtpAuth })
  const wecom = await startFakeWecomApi({ key: options.wecomKey })
  writeAccountsConfig(dataDir, [{ id: 'acct-2', label: 'Two', apiKey: 'readonly-key-2' }])
  const config = defaultConfig({
    dataDir,
    consoleBaseUrl: `${fakeConsole.url}/console`,
    goBaseUrl: fakeConsole.url,
    pollIntervalMs: 45000,
    requestTimeoutMs: 5000,
    webDistDir: path.resolve('dist/web'),
  })
  const wb = createWorkbench({ config })
  const cookie = await createTestAdmin(wb)
  return {
    wb,
    smtp,
    wecom,
    dataDir,
    call: (method: string, urlPath: string, opts: { body?: unknown; headers?: Record<string, string> } = {}) =>
      call(wb, method, urlPath, { ...opts, headers: { cookie, ...(opts.headers ?? {}) } }),
    close: async () => {
      await wb.close()
      await smtp.close()
      await wecom.close()
      await fakeConsole.close()
    },
  }
}

describe('Notification channels management', () => {
  it('creates, masks, updates, persists and deletes email and wecom channels', () => {
    const ctx = makeService()
    try {
      const email = ctx.service.createChannel({
        name: 'Ops Email',
        type: 'email',
        selected: true,
        config: EMAIL_CONFIG,
      })
      expect(email.id).toMatch(/^ch_[0-9a-f]+$/)
      expect(email).toMatchObject({ name: 'Ops Email', type: 'email', enabled: true, selected: true, lastDelivery: null })
      expect(email.config).toEqual({
        host: 'smtp.example.com',
        port: 587,
        secure: false,
        username: 'user@example.com',
        from: 'workbench@example.com',
        to: ['ops@example.com'],
        hasPassword: true,
      })
      expect(JSON.stringify(email)).not.toContain(EMAIL_CONFIG.password)

      const fileText = fs.readFileSync(ctx.filePath, 'utf8')
      expect(fileText).toContain(EMAIL_CONFIG.password)
      if (process.platform !== 'win32') expect(fs.statSync(ctx.filePath).mode & 0o777).toBe(0o600)

      const wecomUrl = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=wecom-secret-key-1'
      const wecom = ctx.service.createChannel({
        name: 'Ops WeCom',
        type: 'wecom',
        config: { webhookUrl: wecomUrl },
      })
      expect(wecom).toMatchObject({ type: 'wecom', enabled: true, selected: false })
      expect(wecom.config).toMatchObject({ hasWebhook: true })
      expect((wecom.config as { webhookUrlMasked: string }).webhookUrlMasked).toContain('***')
      expect((wecom.config as { webhookUrlMasked: string }).webhookUrlMasked).not.toContain('wecom-secret-key-1')
      expect(JSON.stringify(wecom)).not.toContain('wecom-secret-key-1')

      // Partial updates keep secrets when omitted or blank.
      ctx.service.updateChannel(email.id, {
        name: 'Ops Email 2',
        enabled: false,
        selected: false,
        config: { host: 'smtp2.example.com' },
      })
      let stored = ctx.store.get(email.id)!
      expect(stored.name).toBe('Ops Email 2')
      expect(stored.enabled).toBe(false)
      expect((stored.config as EmailChannelConfig).host).toBe('smtp2.example.com')
      expect((stored.config as EmailChannelConfig).password).toBe(EMAIL_CONFIG.password)

      ctx.service.updateChannel(email.id, { config: { password: '' } })
      expect((ctx.store.get(email.id)!.config as EmailChannelConfig).password).toBe(EMAIL_CONFIG.password)
      ctx.service.updateChannel(email.id, { config: { password: 'new-smtp-secret-2' } })
      expect((ctx.store.get(email.id)!.config as EmailChannelConfig).password).toBe('new-smtp-secret-2')

      ctx.service.updateChannel(wecom.id, { selected: true, config: { webhookUrl: '' } })
      expect((ctx.store.get(wecom.id)!.config as WecomChannelConfig).webhookUrl).toBe(wecomUrl)
      ctx.service.updateChannel(wecom.id, {
        config: { webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=wecom-secret-key-2' },
      })
      expect((ctx.store.get(wecom.id)!.config as WecomChannelConfig).webhookUrl).toContain('wecom-secret-key-2')

      const changed = ctx.events.filter((e) => e.type === 'channel.changed')
      expect(changed.some((e) => e.data.action === 'created')).toBe(true)
      expect(changed.some((e) => e.data.action === 'updated')).toBe(true)

      const fresh = new NotificationChannelStore(ctx.filePath)
      expect(fresh.list().map((c) => c.name)).toEqual(['Ops Email 2', 'Ops WeCom'])

      ctx.service.deleteChannel(email.id)
      expect(ctx.store.get(email.id)).toBeNull()
      expect(ctx.events.some((e) => e.type === 'channel.changed' && e.data.action === 'deleted')).toBe(true)
      expect(() => ctx.service.deleteChannel('missing')).toThrowError(NotificationChannelError)
    } finally {
      ctx.db.close()
    }
  })

  it('validates channel payloads with readable 400 errors and 404 for unknown ids', () => {
    const ctx = makeService()
    try {
      const cases: Array<[unknown, RegExp]> = [
        [{ name: '', type: 'email', config: EMAIL_CONFIG }, /名称/],
        [{ name: 'x', type: 'sms', config: {} }, /类型/],
        [{ name: 'x', type: 'email', config: { ...EMAIL_CONFIG, host: '' } }, /host/],
        [{ name: 'x', type: 'email', config: { ...EMAIL_CONFIG, port: 70000 } }, /端口/],
        [{ name: 'x', type: 'email', config: { ...EMAIL_CONFIG, to: [] } }, /收件人/],
        [{ name: 'x', type: 'email', config: { ...EMAIL_CONFIG, password: '' } }, /password/],
        [{ name: 'x', type: 'wecom', config: { webhookUrl: 'ftp://example.com/x' } }, /http/],
        [{ name: 'x', type: 'wecom', config: {} }, /webhookUrl/],
      ]
      for (const [input, re] of cases) {
        let caught: unknown
        try {
          ctx.service.createChannel(input)
        } catch (error) {
          caught = error
        }
        expect(caught).toBeInstanceOf(NotificationChannelError)
        expect((caught as NotificationChannelError).status).toBe(400)
        expect((caught as NotificationChannelError).message).toMatch(re)
      }

      const defaultPort = ctx.service.createChannel({
        name: 'Default Port',
        type: 'email',
        config: { ...EMAIL_CONFIG, port: undefined },
      })
      expect((defaultPort.config as { port: number }).port).toBe(587)

      const channel = ctx.service.createChannel({ name: 'x', type: 'email', config: EMAIL_CONFIG })
      expect(() => ctx.service.updateChannel(channel.id, { type: 'wecom' })).toThrowError(/不可修改/)
      expect(() => ctx.service.updateChannel(channel.id, { config: 5 })).toThrowError(/config/)
      try {
        ctx.service.updateChannel('missing', { name: 'y' })
      } catch (error) {
        expect(error).toBeInstanceOf(NotificationChannelError)
        expect((error as NotificationChannelError).status).toBe(404)
      }
    } finally {
      ctx.db.close()
    }
  })

  it('dispatches alerts only to enabled+selected channels, isolates failures and records redacted deliveries', async () => {
    const failSecret = 'mail-fail-secret-9'
    const failWecomUrl = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=fail-wecom-key-9'
    const ctx = makeService({
      sendEmail: async (config) => {
        if (config.host === 'fail.example.com') {
          throw new Error(`邮件发送失败：auth denied password=${config.password}`)
        }
      },
      sendWecom: async (config) => {
        if (config.webhookUrl === failWecomUrl) {
          throw new Error(`企业微信发送失败：invalid key at ${config.webhookUrl}`)
        }
      },
    })
    try {
      const mailOk = ctx.service.createChannel({
        name: 'Mail OK',
        type: 'email',
        selected: true,
        config: { ...EMAIL_CONFIG, host: 'smtp.example.com' },
      })
      ctx.service.createChannel({
        name: 'Mail Fail',
        type: 'email',
        selected: true,
        config: { ...EMAIL_CONFIG, host: 'fail.example.com', password: failSecret },
      })
      ctx.service.createChannel({
        name: 'WeCom Ok',
        type: 'wecom',
        selected: true,
        config: { webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=wecom-ok-key-1' },
      })
      ctx.service.createChannel({
        name: 'WeCom Fail',
        type: 'wecom',
        selected: true,
        config: { webhookUrl: failWecomUrl },
      })
      ctx.service.createChannel({
        name: 'Not Selected',
        type: 'email',
        selected: false,
        config: { ...EMAIL_CONFIG, host: 'smtp.example.com' },
      })
      ctx.service.createChannel({
        name: 'Disabled',
        type: 'wecom',
        enabled: false,
        selected: true,
        config: { webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=wecom-disabled-key' },
      })
      ctx.calls.length = 0
      ctx.events.length = 0

      await ctx.service.sendAlert(makeAlert())

      expect(ctx.calls.map((c) => c.channelType)).toEqual(['email', 'email', 'wecom', 'wecom'])
      expect(ctx.calls.map((c) => c.config.host ?? c.config.webhookUrl)).toEqual([
        'smtp.example.com',
        'fail.example.com',
        'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=wecom-ok-key-1',
        failWecomUrl,
      ])

      const okMailMessage = ctx.calls[0].message
      expect(okMailMessage.subject).toBe('[OpenCode Workbench][严重] Go One · monthly 96%')
      expect(okMailMessage.text).toContain('级别：严重（critical）')
      expect(okMailMessage.text).toContain('账号：Go One')
      expect(okMailMessage.text).toContain('指标：monthly')
      expect(okMailMessage.text).toContain('阈值：95%')
      expect(okMailMessage.text).toContain('触发值：96%')
      expect(okMailMessage.text).toContain('数据来源：官方')
      expect(okMailMessage.text).toContain('重置时间：')
      const okWecomMessage = ctx.calls[2].message
      expect(okWecomMessage.markdown).toContain('严重')
      expect(okWecomMessage.markdown).toContain('Go One')
      expect(okWecomMessage.markdown).toContain('monthly')
      expect(okWecomMessage.markdown).toContain('96%')

      const deliveries = ctx.repo.listNotificationDeliveries(50)
      expect(deliveries).toHaveLength(4)
      const byName = Object.fromEntries(deliveries.map((d) => [d.channelName, d]))
      expect(byName['Mail OK']).toMatchObject({
        kind: 'alert',
        eventId: 1,
        status: 'sent',
        error: null,
        channelType: 'email',
      })
      expect(byName['Mail OK'].summary).toContain('Go One')
      expect(byName['Mail OK'].summary).toContain('monthly')
      expect(byName['Mail OK'].summary).toContain('严重')
      expect(byName['Mail OK'].summary).toContain('96%')
      expect(byName['WeCom Ok']).toMatchObject({ kind: 'alert', eventId: 1, status: 'sent' })
      expect(byName['Mail Fail']).toMatchObject({ status: 'failed', kind: 'alert' })
      expect(byName['Mail Fail'].error).toContain('邮件发送失败')
      expect(byName['Mail Fail'].error).toContain('***')
      expect(byName['Mail Fail'].error).not.toContain(failSecret)
      expect(byName['WeCom Fail']).toMatchObject({ status: 'failed', kind: 'alert' })
      expect(byName['WeCom Fail'].error).toContain('企业微信发送失败')
      expect(byName['WeCom Fail'].error).not.toContain('fail-wecom-key-9')
      expect(byName['WeCom Fail'].error).toContain('***')
      expect(byName['Not Selected']).toBeUndefined()
      expect(byName['Disabled']).toBeUndefined()
      expect(ctx.events.filter((e) => e.type === 'notification.delivery')).toHaveLength(4)

      // notifyEnabled=false suppresses external sends and delivery records.
      ctx.repo.setSettings({ notifyEnabled: false })
      ctx.calls.length = 0
      ctx.events.length = 0
      await ctx.service.sendAlert(makeAlert({ id: 2 }))
      expect(ctx.calls).toHaveLength(0)
      expect(ctx.repo.listNotificationDeliveries(50)).toHaveLength(4)
      expect(ctx.events).toHaveLength(0)

      // lastDelivery is exposed on the channel view.
      const views = ctx.service.listChannels()
      expect(views.find((v) => v.name === 'Mail OK')?.lastDelivery?.status).toBe('sent')
      expect(views.find((v) => v.name === 'Not Selected')?.lastDelivery).toBeNull()
      expect(views.find((v) => v.id === mailOk.id)?.config).not.toHaveProperty('password')
    } finally {
      ctx.db.close()
    }
  })

  it('test send works regardless of selection/enabled state and records test deliveries', async () => {
    const ctx = makeService({
      sendWecom: async () => {
        throw new Error('企业微信发送失败：boom')
      },
    })
    try {
      const email = ctx.service.createChannel({
        name: 'Idle Mail',
        type: 'email',
        enabled: false,
        selected: false,
        config: EMAIL_CONFIG,
      })
      ctx.repo.setSettings({ notifyEnabled: false })
      const okResult = await ctx.service.testChannel(email.id)
      expect(okResult.ok).toBe(true)
      expect(okResult.delivery).toMatchObject({
        kind: 'test',
        eventId: null,
        status: 'sent',
        summary: '测试通知',
        channelName: 'Idle Mail',
        error: null,
      })
      expect(ctx.calls.at(-1)?.message.subject).toContain('测试通知')
      expect(ctx.calls.at(-1)?.message.text).toContain('测试通知')
      expect(ctx.calls.at(-1)?.message.text).toContain('示例账号')
      expect(ctx.events.some((e) => e.type === 'notification.delivery' && e.data.kind === 'test')).toBe(true)

      const wecom = ctx.service.createChannel({
        name: 'Broken WeCom',
        type: 'wecom',
        config: { webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=secret-key-x' },
      })
      const failResult = await ctx.service.testChannel(wecom.id)
      expect(failResult.ok).toBe(false)
      expect(failResult.error).toContain('企业微信发送失败')
      expect(failResult.delivery).toMatchObject({ kind: 'test', eventId: null, status: 'failed' })
      expect(failResult.error).not.toContain('secret-key-x')

      await expect(ctx.service.testChannel('missing')).rejects.toMatchObject({ status: 404 })
    } finally {
      ctx.db.close()
    }
  })
})

describe('Notification delivery integration (fake SMTP + fake WeCom + fake Console)', () => {
  it('delivers alert notifications through selected channels, records deliveries and keeps secrets out of API/DB', async () => {
    const smtpPass = 'smtp-integration-secret-77'
    const wecomKey = 'wecom-integration-secret-88'
    const ctx = await setupIntegration({ smtpAuth: { user: 'mailer', pass: smtpPass }, wecomKey })
    try {
      const events: string[] = []
      ctx.wb.events.subscribe((ev) => events.push(ev.type))
      const emailRes = await ctx.call('POST', '/api/notification-channels', {
        headers: CONFIRM,
        body: {
          name: 'Ops Mail',
          type: 'email',
          enabled: true,
          selected: true,
          config: {
            host: ctx.smtp.host,
            port: ctx.smtp.port,
            secure: false,
            username: 'mailer',
            password: smtpPass,
            from: 'workbench@example.com',
            to: ['ops@example.com', 'oncall@example.com'],
          },
        },
      })
      expect(emailRes.status).toBe(200)
      const wecomRes = await ctx.call('POST', '/api/notification-channels', {
        headers: CONFIRM,
        body: {
          name: 'Ops WeCom',
          type: 'wecom',
          enabled: true,
          selected: true,
          config: { webhookUrl: ctx.wecom.webhookUrl },
        },
      })
      expect(wecomRes.status).toBe(200)
      const notSelected = await ctx.call('POST', '/api/notification-channels', {
        headers: CONFIRM,
        body: {
          name: 'Skip Mail',
          type: 'email',
          enabled: true,
          selected: false,
          config: {
            host: ctx.smtp.host,
            port: ctx.smtp.port,
            secure: false,
            username: 'mailer',
            password: smtpPass,
            from: 'workbench@example.com',
            to: ['skip@example.com'],
          },
        },
      })
      expect(notSelected.status).toBe(200)
      const disabled = await ctx.call('POST', '/api/notification-channels', {
        headers: CONFIRM,
        body: {
          name: 'Disabled WeCom',
          type: 'wecom',
          enabled: false,
          selected: true,
          config: { webhookUrl: `${ctx.wecom.url}/cgi-bin/webhook/send?key=${wecomKey}-disabled` },
        },
      })
      expect(disabled.status).toBe(200)

      const refresh = await ctx.call('POST', '/api/quotas/refresh')
      expect(refresh.status).toBe(200)
      await ctx.wb.notifications.flush()

      expect(ctx.smtp.messages).toHaveLength(1)
      const mail = ctx.smtp.messages[0]
      expect(mail.from).toContain('workbench@example.com')
      expect(mail.to.join(' ')).toContain('ops@example.com')
      expect(mail.to.join(' ')).toContain('oncall@example.com')
      expect(mail.to.join(' ')).not.toContain('skip@example.com')
      expect(mail.auth).toEqual({ user: 'mailer', pass: smtpPass })
      const decoded = decodeMailRaw(mail.raw)
      expect(decoded).toContain('OpenCode Workbench')
      expect(decoded).toContain('严重')
      expect(decoded).toContain('Two')
      expect(decoded).toContain('monthly')
      expect(decoded).toContain('95%')
      expect(decoded).toContain('96%')
      expect(decoded).toContain('官方')
      expect(decoded).toContain('重置时间')

      expect(ctx.wecom.state.requests).toHaveLength(1)
      const req = ctx.wecom.state.requests[0]
      expect(req.method).toBe('POST')
      expect(req.path).toBe('/cgi-bin/webhook/send')
      expect(req.query).toContain(`key=${wecomKey}`)
      expect(req.headers['user-agent']).toBe('OpenCode-Workbench/0.1')
      expect(req.headers['content-type']).toContain('application/json')
      expect(req.body).toMatchObject({ msgtype: 'markdown' })
      const content = req.body.markdown.content as string
      expect(content).toContain('严重')
      expect(content).toContain('Two')
      expect(content).toContain('monthly')
      expect(content).toContain('95%')
      expect(content).toContain('96%')
      expect(content).toContain('官方')

      expect(events).toContain('notification.delivery')
      expect(events).toContain('channel.changed')

      const deliveriesRes = await ctx.call('GET', '/api/notification-deliveries?limit=50')
      expect(deliveriesRes.status).toBe(200)
      const deliveries = deliveriesRes.json.items as any[]
      expect(deliveries).toHaveLength(2)
      expect(deliveries.every((d) => d.kind === 'alert' && d.status === 'sent' && typeof d.eventId === 'number')).toBe(true)
      expect(deliveries.map((d) => d.channelName).sort()).toEqual(['Ops Mail', 'Ops WeCom'])
      const alertEvents = (await ctx.call('GET', '/api/alerts/events?limit=10')).json.items as any[]
      expect(alertEvents.some((e) => e.meterKey === 'monthly' && e.credentialId === 'acct-2')).toBe(true)

      // Same window: second refresh does not duplicate deliveries.
      await ctx.call('POST', '/api/quotas/refresh')
      await ctx.wb.notifications.flush()
      expect(ctx.smtp.messages).toHaveLength(1)
      expect(ctx.wecom.state.requests).toHaveLength(1)
      expect((await ctx.call('GET', '/api/notification-deliveries?limit=50')).json.items).toHaveLength(2)

      const channelsRes = await ctx.call('GET', '/api/notification-channels')
      expect(channelsRes.json.items as any[]).toHaveLength(4)
      const emailItem = (channelsRes.json.items as any[]).find((i) => i.name === 'Ops Mail')
      expect(emailItem.config.hasPassword).toBe(true)
      expect(emailItem.config.password).toBeUndefined()
      expect(emailItem.lastDelivery).toMatchObject({ status: 'sent', kind: 'alert' })
      const wecomItem = (channelsRes.json.items as any[]).find((i) => i.name === 'Ops WeCom')
      expect(wecomItem.config.webhookUrlMasked).not.toContain(wecomKey)
      expect(wecomItem.config.webhookUrlMasked).toContain('***')

      for (const text of [
        channelsRes.text,
        deliveriesRes.text,
        (await ctx.call('GET', '/api/health')).text,
        (await ctx.call('GET', '/api/notification-channels')).text,
      ]) {
        expect(text).not.toContain(smtpPass)
        expect(text).not.toContain(wecomKey)
        expect(text).not.toContain(wecomKey + '-disabled')
      }

      const channelsFile = fs.readFileSync(path.join(ctx.dataDir, 'channels.json'), 'utf8')
      expect(channelsFile).toContain(smtpPass)
      expect(channelsFile).toContain(wecomKey)
      if (process.platform !== 'win32') {
        expect(fs.statSync(path.join(ctx.dataDir, 'channels.json')).mode & 0o777).toBe(0o600)
      }
      ctx.wb.db.pragma('wal_checkpoint(FULL)')
      const dbBytes = fs.readFileSync(path.join(ctx.dataDir, 'workbench.db'))
      expect(dbBytes.includes(Buffer.from(smtpPass))).toBe(false)
      expect(dbBytes.includes(Buffer.from(wecomKey))).toBe(false)
      const staticChannels = await ctx.call('GET', '/channels.json')
      expect(staticChannels.text).not.toContain(smtpPass)
      expect(staticChannels.text).not.toContain(wecomKey)
    } finally {
      await ctx.close()
    }
  })

  it('suppresses external notifications when notifyEnabled is false', async () => {
    const ctx = await setupIntegration()
    try {
      const created = await ctx.call('POST', '/api/notification-channels', {
        headers: CONFIRM,
        body: {
          name: 'Ops Mail',
          type: 'email',
          selected: true,
          config: {
            host: ctx.smtp.host,
            port: ctx.smtp.port,
            secure: false,
            username: '',
            password: '',
            from: 'workbench@example.com',
            to: ['ops@example.com'],
          },
        },
      })
      expect(created.status).toBe(200)
      const settings = await ctx.call('PUT', '/api/settings', { body: { notifyEnabled: false } })
      expect(settings.status).toBe(200)
      const refresh = await ctx.call('POST', '/api/quotas/refresh')
      expect(refresh.status).toBe(200)
      await ctx.wb.notifications.flush()
      expect(ctx.smtp.messages).toHaveLength(0)
      expect((await ctx.call('GET', '/api/notification-deliveries?limit=50')).json.items).toHaveLength(0)
    } finally {
      await ctx.close()
    }
  })

  it('handles test sends, confirm headers and readable failures over HTTP', async () => {
    const wecomKey = 'wecom-key-test'
    const ctx = await setupIntegration({ smtpAuth: { user: 'mailer', pass: 'correct-pass' }, wecomKey })
    try {
      // Missing confirm header.
      const noConfirm = await ctx.call('POST', '/api/notification-channels', {
        body: { name: 'x', type: 'wecom', config: { webhookUrl: ctx.wecom.webhookUrl } },
      })
      expect(noConfirm.status).toBe(400)
      expect((await ctx.call('GET', '/api/notification-channels')).json.items).toHaveLength(0)

      // Readable validation error.
      const invalid = await ctx.call('POST', '/api/notification-channels', {
        headers: CONFIRM,
        body: { name: 'Bad Mail', type: 'email', config: { host: '', port: 587, from: 'a@example.com', to: ['b@example.com'] } },
      })
      expect(invalid.status).toBe(400)
      expect(invalid.json.error).toContain('host')

      // PATCH / DELETE confirm semantics.
      const temp = await ctx.call('POST', '/api/notification-channels', {
        headers: CONFIRM,
        body: {
          name: 'Temp',
          type: 'wecom',
          config: { webhookUrl: `${ctx.wecom.url}/cgi-bin/webhook/send?key=temp-key` },
        },
      })
      expect(temp.status).toBe(200)
      const tempId = temp.json.item.id as string
      expect((await ctx.call('PATCH', `/api/notification-channels/${tempId}`, { body: { selected: true } })).status).toBe(400)
      expect(
        ((await ctx.call('GET', '/api/notification-channels')).json.items as any[]).find((i) => i.id === tempId).selected,
      ).toBe(false)
      const patched = await ctx.call('PATCH', `/api/notification-channels/${tempId}`, {
        headers: CONFIRM,
        body: { selected: true },
      })
      expect(patched.status).toBe(200)
      expect(patched.json.item.selected).toBe(true)
      expect((await ctx.call('DELETE', `/api/notification-channels/${tempId}`)).status).toBe(400)
      expect((await ctx.call('DELETE', `/api/notification-channels/${tempId}`, { headers: CONFIRM })).status).toBe(200)
      expect((await ctx.call('PATCH', `/api/notification-channels/${tempId}`, { headers: CONFIRM, body: { selected: false } })).status).toBe(404)

      // WeCom errcode failure includes readable (redacted) error.
      ctx.wecom.state.mode = 'errcode'
      const wecom = await ctx.call('POST', '/api/notification-channels', {
        headers: CONFIRM,
        body: { name: 'WeCom', type: 'wecom', selected: true, config: { webhookUrl: ctx.wecom.webhookUrl } },
      })
      const wecomId = wecom.json.item.id as string
      expect((await ctx.call('POST', `/api/notification-channels/${wecomId}/test`)).status).toBe(400)
      const failedTest = await ctx.call('POST', `/api/notification-channels/${wecomId}/test`, { headers: CONFIRM })
      expect(failedTest.status).toBe(200)
      expect(failedTest.json).toMatchObject({ ok: false })
      expect(failedTest.json.delivery).toMatchObject({ kind: 'test', eventId: null, status: 'failed' })
      expect(failedTest.json.error).toContain('errcode=93000')
      expect(failedTest.json.error).toContain('企业微信发送失败')
      expect(failedTest.text).not.toContain(wecomKey)

      ctx.wecom.state.mode = 'ok'
      const okTest = await ctx.call('POST', `/api/notification-channels/${wecomId}/test`, { headers: CONFIRM })
      expect(okTest.status).toBe(200)
      expect(okTest.json).toMatchObject({ ok: true })
      expect(okTest.json.delivery.status).toBe('sent')
      expect(ctx.wecom.state.requests.at(-1)!.body.markdown.content).toContain('测试通知')

      // Email auth failure is readable and does not leak the password.
      const wrongPassword = 'wrong-secret-pw-9'
      const email = await ctx.call('POST', '/api/notification-channels', {
        headers: CONFIRM,
        body: {
          name: 'Mail',
          type: 'email',
          selected: true,
          config: {
            host: ctx.smtp.host,
            port: ctx.smtp.port,
            secure: false,
            username: 'mailer',
            password: wrongPassword,
            from: 'workbench@example.com',
            to: ['ops@example.com'],
          },
        },
      })
      const emailId = email.json.item.id as string
      const emailFail = await ctx.call('POST', `/api/notification-channels/${emailId}/test`, { headers: CONFIRM })
      expect(emailFail.status).toBe(200)
      expect(emailFail.json.ok).toBe(false)
      expect(emailFail.json.error).toContain('邮件发送失败')
      expect(emailFail.json.error).not.toContain(wrongPassword)
      expect(emailFail.json.delivery.status).toBe('failed')

      // Unknown channel -> 404.
      expect((await ctx.call('POST', '/api/notification-channels/missing/test', { headers: CONFIRM })).status).toBe(404)

      const deliveries = (await ctx.call('GET', '/api/notification-deliveries?limit=50')).json.items as any[]
      const testDeliveries = deliveries.filter((d) => d.kind === 'test')
      expect(testDeliveries).toHaveLength(3)
      const deliveriesText = JSON.stringify(deliveries)
      expect(deliveriesText).not.toContain(wecomKey)
      expect(deliveriesText).not.toContain(wrongPassword)
    } finally {
      await ctx.close()
    }
  })
})
