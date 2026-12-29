import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { AccountStore, envAccountId, parseEnvKeys, parseNamedEnvAccounts } from '../src/accounts/store'
import { AccountService, AccountServiceError } from '../src/accounts/service'
import { ConsoleApiClient } from '../src/console/client'
import { openDb } from '../src/store/db'
import { Repository } from '../src/store/repository'
import { defaultFakeAccounts, startFakeConsoleApi, tempDir, writeAccountsConfig } from './helpers'

const UA = 'OpenCode-Workbench/0.1'

async function setup(env: Record<string, string> = {}) {
  const dir = tempDir()
  const dataDir = path.join(dir, 'data')
  const fake = await startFakeConsoleApi()
  const db = openDb(path.join(dataDir, 'workbench.db'))
  const repo = new Repository(db)
  repo.ensureDefaults()
  const store = new AccountStore(path.join(dataDir, 'accounts.json'), env)
  const client = new ConsoleApiClient({ consoleBaseUrl: `${fake.url}/console`, goBaseUrl: fake.url, timeoutMs: 5000, userAgent: UA })
  const service = new AccountService({ repo, store, client })
  return { dir, dataDir, fake, db, repo, store, client, service, close: async () => { db.close(); await fake.close() } }
}

describe('AccountStore', () => {
  it('adds, renames, removes file accounts and merges env keys without duplicates', () => {
    const dir = tempDir()
    const file = path.join(dir, 'accounts.json')
    const store = new AccountStore(file, {
      OCW_CONSOLE_API_KEY: 'env-single',
      OCW_CONSOLE_API_KEYS: 'env-a, env-b\n env-single',
    })
    expect(store.load()).toEqual([
      { id: envAccountId('env-a'), name: '', apiKey: 'env-a', createdAt: 0, source: 'env' },
      { id: envAccountId('env-b'), name: '', apiKey: 'env-b', createdAt: 0, source: 'env' },
      { id: envAccountId('env-single'), name: '', apiKey: 'env-single', createdAt: 0, source: 'env' },
    ])
    store.add({ id: 'acct_1', name: 'One', apiKey: 'file-key', createdAt: 10 })
    expect(store.load().map((a) => [a.id, a.source])).toEqual([
      ['acct_1', 'file'],
      [envAccountId('env-a'), 'env'],
      [envAccountId('env-b'), 'env'],
      [envAccountId('env-single'), 'env'],
    ])
    expect(store.updateName('acct_1', 'Renamed')).toBe(true)
    expect(store.load().find((a) => a.id === 'acct_1')?.name).toBe('Renamed')
    expect(store.updateName('nope', 'x')).toBe(false)
    expect(store.remove('acct_1')).toBe(true)
    expect(store.remove('acct_1')).toBe(false)
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(raw.accounts).toEqual([])
    // env keys cannot be removed from the file store
    expect(store.remove(envAccountId('env-a'))).toBe(false)
  })

  it('parses JSON-array env keys, named env accounts and tolerates missing files', () => {
    expect(parseEnvKeys({ OCW_CONSOLE_API_KEYS: '[" k1 ", "k2", "", "k1"]' })).toEqual(['k1', 'k2'])
    expect(parseEnvKeys({ OCW_CONSOLE_API_KEY: ' k1 ' })).toEqual(['k1'])
    expect(parseEnvKeys({})).toEqual([])
    expect(parseNamedEnvAccounts({ OCW_CONSOLE_ACCOUNTS: '[{"name":"主账号","apiKey":"k1"},{"name":"备用","key":"k2"},{"name":"坏","apiKey":""}]' })).toEqual([
      { name: '主账号', apiKey: 'k1' },
      { name: '备用', apiKey: 'k2' },
    ])
    expect(parseNamedEnvAccounts({ OCW_CONSOLE_ACCOUNTS: '主账号=k1\n备用=k2\n' })).toEqual([
      { name: '主账号', apiKey: 'k1' },
      { name: '备用', apiKey: 'k2' },
    ])
    const store = new AccountStore(path.join(tempDir(), 'nope.json'), {
      OCW_CONSOLE_ACCOUNTS: '[]',
      OCW_CONSOLE_API_KEYS: JSON.stringify(['k1']),
      OCW_CONSOLE_API_KEY: 'k2',
    })
    expect(store.load().map((a) => [a.name, a.apiKey, a.source])).toEqual([
      ['', 'k1', 'env'],
      ['', 'k2', 'env'],
    ])
  })
})

describe('AccountService', () => {
  it('syncs file accounts through /api/v2/me and stores no API keys in workbench.db', async () => {
    const ctx = await setup()
    try {
      writeAccountsConfig(ctx.dataDir, [
        { id: 'acct-1', label: 'One', apiKey: 'readonly-key-1' },
        { id: 'acct-2', label: 'Two', apiKey: 'readonly-key-2' },
        { id: 'acct-exp', label: 'Expired', apiKey: 'expired-key' },
      ])
      const accounts = await ctx.service.syncAll()
      expect(accounts.map((a) => a.credentialId).sort()).toEqual(['acct-1', 'acct-2', 'acct-exp'])
      const metas = ctx.repo.listAccountMeta()
      expect(metas.get('acct-1')).toMatchObject({
        workspaceId: 'wrk_one',
        workspaceName: 'Workspace One',
        identity: 'one@example.com',
        keyId: 'sk_one',
        keyPrefix: 'oc_sk_one',
        credentialKind: 'personal_key',
        effectiveRole: 'owner',
        permissions: 'read',
        source: 'file',
        lastError: null,
      })
      expect(metas.get('acct-1')?.scopes).toContain('usage:read')
      expect(metas.get('acct-exp')?.lastError).toContain('凭证失效')
      expect(metas.get('acct-exp')?.workspaceId).toBeNull()
      expect(ctx.service.getCredential('acct-1')).toEqual({ kind: 'console_key', key: 'readonly-key-1' })
      expect(ctx.service.getCredential('missing')).toBeNull()

      ctx.db.pragma('wal_checkpoint(FULL)')
      const dbBytes = fs.readFileSync(ctx.repo instanceof Repository ? path.join(ctx.dataDir, 'workbench.db') : '')
      for (const secret of ['readonly-key-1', 'readonly-key-2', 'expired-key']) {
        expect(dbBytes.includes(Buffer.from(secret))).toBe(false)
      }
    } finally {
      await ctx.close()
    }
  })

  it('adds a validated account, rejects duplicates/invalid keys, renames and removes', async () => {
    const ctx = await setup()
    try {
      writeAccountsConfig(ctx.dataDir, [{ id: 'acct-1', label: 'One', apiKey: 'readonly-key-1' }])
      const extra = defaultFakeAccounts()[0]
      ctx.fake.state.accounts.set('new-key', { ...extra, token: 'new-key', workspaceId: 'wrk_new', workspaceName: 'New Workspace', keyId: 'sk_new', keyPrefix: 'oc_sk_new' })
      const added = await ctx.service.addAccount({ name: '', apiKey: 'new-key' })
      expect(added.account.label).toBe('New Workspace')
      expect(added.meta).toMatchObject({ workspaceId: 'wrk_new', keyId: 'sk_new', lastError: null })
      expect(ctx.service.getCredential(added.account.credentialId)).toEqual({ kind: 'console_key', key: 'new-key' })
      const fileRaw = JSON.parse(fs.readFileSync(path.join(ctx.dataDir, 'accounts.json'), 'utf8'))
      expect(fileRaw.accounts.some((a: any) => a.apiKey === 'new-key')).toBe(true)

      await expect(ctx.service.addAccount({ apiKey: 'new-key' })).rejects.toMatchObject({ status: 409 })
      await expect(ctx.service.addAccount({ apiKey: 'expired-key' })).rejects.toMatchObject({ status: 400 })
      await expect(ctx.service.addAccount({ apiKey: '' })).rejects.toMatchObject({ status: 400 })

      const named = await ctx.service.addAccount({ name: '主力账号', apiKey: 'limited-key' })
      expect(named.account.label).toBe('主力账号')
      expect(JSON.parse(fs.readFileSync(path.join(ctx.dataDir, 'accounts.json'), 'utf8')).accounts.find((a: any) => a.id === named.account.credentialId).name).toBe('主力账号')

      const renamed = await ctx.service.renameAccount('acct-1', 'One Renamed')
      expect(renamed.account.label).toBe('One Renamed')
      expect(ctx.repo.getAccount('acct-1')?.label).toBe('One Renamed')
      expect(JSON.parse(fs.readFileSync(path.join(ctx.dataDir, 'accounts.json'), 'utf8')).accounts.find((a: any) => a.id === 'acct-1').name).toBe('One Renamed')
      await expect(ctx.service.renameAccount('nope', 'X')).rejects.toMatchObject({ status: 404 })
      await expect(ctx.service.renameAccount('acct-1', '  ')).rejects.toMatchObject({ status: 400 })

      await ctx.service.removeAccount('acct-1')
      expect(ctx.repo.getAccount('acct-1')).toBeNull()
      expect(ctx.repo.listAccountMeta().has('acct-1')).toBe(false)
      expect(ctx.service.getCredential('acct-1')).toBeNull()
      await expect(ctx.service.removeAccount('acct-1')).rejects.toBeInstanceOf(AccountServiceError)
    } finally {
      await ctx.close()
    }
  })

  it('supports multiple named env-provided keys as read-only accounts', async () => {
    const ctx = await setup({
      OCW_CONSOLE_ACCOUNTS: JSON.stringify([
        { name: '主账号', apiKey: 'readonly-key-1' },
        { name: '备用账号', apiKey: 'readonly-key-2' },
      ]),
    })
    try {
      const accounts = await ctx.service.syncAll()
      expect(accounts.map((a) => a.label).sort()).toEqual(['主账号', '备用账号'])
      const metas = ctx.repo.listAccountMeta()
      for (const a of accounts) {
        expect(metas.get(a.credentialId)?.source).toBe('env')
        expect(a.readonly).toBe(true)
        await expect(ctx.service.removeAccount(a.credentialId)).rejects.toMatchObject({ status: 400 })
        await expect(ctx.service.renameAccount(a.credentialId, 'X')).rejects.toMatchObject({ status: 400 })
      }
      expect(metas.get(accounts[0].credentialId)?.workspaceId).toBe('wrk_one')
      expect(metas.get(accounts[1].credentialId)?.workspaceId).toBe('wrk_two')
      expect(ctx.service.getCredential(accounts[0].credentialId)?.kind).toBe('console_key')
    } finally {
      await ctx.close()
    }
  })

  it('removes stale accounts and preserves previous metadata when /me fails', async () => {
    const ctx = await setup()
    try {
      writeAccountsConfig(ctx.dataDir, [{ id: 'acct-1', label: 'One', apiKey: 'readonly-key-1' }])
      await ctx.service.syncAll()
      // key becomes expired -> meta keeps workspace but records lastError
      ctx.fake.state.expiredTokens.add('readonly-key-1')
      await ctx.service.syncAll()
      const meta = ctx.repo.listAccountMeta().get('acct-1')
      expect(meta?.workspaceId).toBe('wrk_one')
      expect(meta?.lastError).toContain('凭证失效')
      // remove from config -> removed from DB on next sync
      writeAccountsConfig(ctx.dataDir, [])
      const remaining = await ctx.service.syncAll()
      expect(remaining).toEqual([])
      expect(ctx.repo.listAccountMeta().size).toBe(0)
    } finally {
      await ctx.close()
    }
  })
})
