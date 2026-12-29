import { randomUUID } from 'node:crypto'
import type { AccountMeta, AccountRef, AdapterCredential } from '../core/types'
import type { Repository } from '../store/repository'
import type { ConsoleApiClient, ConsoleMe } from '../console/client'
import type { AccountStore, StoredAccount } from './store'

export class AccountServiceError extends Error {
  readonly status: number
  constructor(message: string, status = 400) {
    super(message)
    this.name = 'AccountServiceError'
    this.status = status
  }
}

export interface AccountServiceDeps {
  repo: Repository
  store: AccountStore
  client: ConsoleApiClient
  now?: () => number
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Owns Console API key accounts: merges file/env keys, validates each key via
 * GET /api/v2/me, mirrors non-secret metadata into workbench.db, and serves
 * API keys to the poller from memory only.
 */
export class AccountService {
  private keys = new Map<string, string>()
  private lastSyncAt: number | null = null
  private readonly now: () => number

  constructor(private readonly deps: AccountServiceDeps) {
    this.now = deps.now ?? (() => Date.now())
  }

  getCredential(credentialId: string): AdapterCredential | null {
    const key = this.keys.get(credentialId)
    return key ? { kind: 'console_key', key } : null
  }

  getApiKey(credentialId: string): string | null {
    return this.keys.get(credentialId) ?? null
  }

  getLastSyncAt(): number | null {
    return this.lastSyncAt
  }

  private buildMeta(entry: StoredAccount, me: ConsoleMe | null, prev: AccountMeta | undefined, error: string | null): AccountMeta {
    return {
      credentialId: entry.id,
      keyId: me?.keyId ?? prev?.keyId ?? null,
      keyPrefix: me?.keyPrefix ?? prev?.keyPrefix ?? null,
      credentialKind: me?.credentialKind ?? prev?.credentialKind ?? null,
      identity: me?.identity ?? prev?.identity ?? null,
      workspaceId: me?.workspaceId ?? prev?.workspaceId ?? null,
      workspaceName: me?.workspaceName ?? prev?.workspaceName ?? null,
      effectiveRole: me?.effectiveRole ?? prev?.effectiveRole ?? null,
      permissions: me?.permissions ?? prev?.permissions ?? null,
      scopes: me?.scopes ?? prev?.scopes ?? [],
      expiresAt: me?.expiresAt ?? prev?.expiresAt ?? null,
      source: entry.source,
      lastError: error,
      updatedAt: this.now(),
    }
  }

  async syncAll(): Promise<AccountRef[]> {
    let entries: StoredAccount[]
    try {
      entries = this.deps.store.load()
    } catch (error) {
      throw new AccountServiceError(`读取账号配置失败：${messageOf(error)}`, 500)
    }
    const prevMeta = this.deps.repo.listAccountMeta()
    const refs: Omit<AccountRef, 'firstSeenAt' | 'lastSeenAt'>[] = []
    const newKeys = new Map<string, string>()
    const keep = new Set<string>()

    for (const entry of entries) {
      keep.add(entry.id)
      let me: ConsoleMe | null = null
      let error: string | null = null
      try {
        me = await this.deps.client.me(entry.apiKey)
      } catch (err) {
        error = messageOf(err)
      }
      const prev = prevMeta.get(entry.id)
      const label =
        entry.name.trim() ||
        me?.workspaceName ||
        prev?.workspaceName ||
        me?.keyPrefix ||
        prev?.keyPrefix ||
        entry.id
      refs.push({
        credentialId: entry.id,
        integrationId: 'opencode',
        label,
        credentialType: 'key',
        active: true,
        readonly: entry.source === 'env',
      })
      this.deps.repo.upsertAccountMeta(this.buildMeta(entry, me, prev, error))
      newKeys.set(entry.id, entry.apiKey)
    }

    this.deps.repo.upsertAccounts(refs, this.now())
    for (const id of prevMeta.keys()) {
      if (!keep.has(id)) this.deps.repo.deleteAccountMeta(id)
    }
    this.keys = newKeys
    this.lastSyncAt = this.now()
    const sourceById = new Map(entries.map((e) => [e.id, e.source]))
    return this.deps.repo.listAccounts().map((a) => ({
      ...a,
      readonly: a.readonly || sourceById.get(a.credentialId) === 'env',
    }))
  }

  async addAccount(input: { name?: unknown; label?: unknown; apiKey?: unknown }): Promise<{ account: AccountRef; meta: AccountMeta }> {
    const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : ''
    if (!apiKey) throw new AccountServiceError('apiKey 不能为空', 400)
    if (apiKey.length > 500) throw new AccountServiceError('apiKey 过长', 400)
    const nameInput = typeof input.name === 'string' ? input.name : typeof input.label === 'string' ? input.label : ''
    const normalizedName = nameInput.trim()
    if (normalizedName.length > 100) throw new AccountServiceError('账号名称不能超过 100 字符', 400)

    let entries: StoredAccount[]
    try {
      entries = this.deps.store.load()
    } catch (error) {
      throw new AccountServiceError(`读取账号配置失败：${messageOf(error)}`, 500)
    }
    if (entries.some((e) => e.apiKey === apiKey)) throw new AccountServiceError('该 API key 已存在', 409)

    let me: ConsoleMe
    try {
      me = await this.deps.client.me(apiKey)
    } catch (error) {
      throw new AccountServiceError(`API key 校验失败：${messageOf(error)}`, 400)
    }
    for (const meta of this.deps.repo.listAccountMeta().values()) {
      if (meta.keyId && meta.keyId === me.keyId) throw new AccountServiceError('该 API key 已存在', 409)
    }

    const id = `acct_${randomUUID().replace(/-/g, '').slice(0, 16)}`
    const name = normalizedName || me.workspaceName || me.keyPrefix || id
    try {
      this.deps.store.add({ id, name, apiKey, createdAt: this.now() })
    } catch (error) {
      throw new AccountServiceError(`保存账号配置失败：${messageOf(error)}`, 500)
    }
    await this.syncAll()
    const account = this.deps.repo.getAccount(id)
    const meta = this.deps.repo.listAccountMeta().get(id)
    if (!account || !meta) throw new AccountServiceError('账号保存后未能读回', 500)
    return { account, meta }
  }

  async renameAccount(id: string, nameInput: unknown): Promise<{ account: AccountRef; meta: AccountMeta }> {
    const label = typeof nameInput === 'string' ? nameInput.trim() : ''
    if (!label || label.length > 100) throw new AccountServiceError('账号名称必须为 1–100 字符的非空字符串', 400)
    const entries = this.deps.store.load()
    const entry = entries.find((e) => e.id === id)
    if (!entry) throw new AccountServiceError(`账号不存在：${id}`, 404)
    if (entry.source === 'env') throw new AccountServiceError('环境变量账号不可改名', 400)
    if (!this.deps.store.updateName(id, label)) throw new AccountServiceError(`账号不存在：${id}`, 404)
    this.deps.repo.upsertAccounts(
      this.deps.repo.listAccounts().map((a) => ({ ...a, label: a.credentialId === id ? label : a.label })),
      this.now(),
    )
    const account = this.deps.repo.getAccount(id)
    const meta = this.deps.repo.listAccountMeta().get(id)
    if (!account || !meta) throw new AccountServiceError(`账号不存在：${id}`, 404)
    return { account, meta }
  }

  async removeAccount(id: string): Promise<void> {
    const entries = this.deps.store.load()
    const entry = entries.find((e) => e.id === id)
    if (!entry) throw new AccountServiceError(`账号不存在：${id}`, 404)
    if (entry.source === 'env') throw new AccountServiceError('环境变量账号不可删除', 400)
    if (!this.deps.store.remove(id)) throw new AccountServiceError(`账号不存在：${id}`, 404)
    this.deps.repo.deleteAccount(id)
    this.keys.delete(id)
  }
}
