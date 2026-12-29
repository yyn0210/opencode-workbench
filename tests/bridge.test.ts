import { describe, expect, it } from 'vitest'
import { defaultConfig } from '../src/core/config'
import { OpenCodeBridge, BridgeError } from '../src/opencode/bridge'
import { openDb } from '../src/store/db'
import { Repository } from '../src/store/repository'
import { makeDefaultCredentials, seedOpencodeDb, startFakeOpencode, tempDir, writeServiceJson } from './helpers'

function setupDirs() {
  const dir = tempDir()
  return { dataDir: dir, stateDir: `${dir}/state`, opencodeDataDir: `${dir}/opencode` }
}

describe('OpenCodeBridge', () => {
  it('discovers accounts via API, includes environment connections, and never returns secrets', async () => {
    const dirs = setupDirs()
    const fake = await startFakeOpencode({
      credentials: makeDefaultCredentials('http://unused'),
      envConnections: [{ integrationId: 'dth', name: 'DTH_API_KEY' }],
      password: 'pw',
    })
    const db = openDb(`${dirs.dataDir}/workbench.db`)
    const repo = new Repository(db)
    const config = defaultConfig({
      dataDir: dirs.dataDir,
      opencodeStateDir: dirs.stateDir,
      opencodeDataDir: dirs.opencodeDataDir,
      opencodeBaseUrl: fake.url,
      opencodePassword: 'pw',
    })
    const bridge = new OpenCodeBridge(config)
    try {
      const result = await bridge.syncAccounts(repo)
      expect(result.source).toBe('api')
      const byId = Object.fromEntries(result.accounts.map((a) => [a.credentialId, a]))
      expect(byId['cred-go-1']).toMatchObject({ integrationId: 'opencode-go', label: 'Go One', credentialType: 'key', active: true, readonly: false })
      expect(byId['cred-console']).toMatchObject({ integrationId: 'opencode', credentialType: 'oauth', active: false })
      expect(byId['env:dth:DTH_API_KEY']).toMatchObject({
        integrationId: 'dth',
        label: 'DTH_API_KEY',
        credentialType: 'environment',
        active: false,
        readonly: true,
      })
      const serialized = JSON.stringify(result.accounts)
      expect(serialized).not.toContain('go-key-1')
      expect(serialized).not.toContain('console-access-token')
      expect(serialized).not.toContain('sk-FAKE-SECRET-VALUE-12345')
      expect(bridge.getCachedCredential('cred-go-1')).toEqual({ kind: 'key', key: 'go-key-1' })
      const oauth = bridge.getCachedCredential('cred-console')
      expect(oauth).toMatchObject({ kind: 'oauth', accessToken: 'console-access-token', metadata: { orgID: 'wrk_test' } })
      expect(bridge.getCachedCredential('env:dth:DTH_API_KEY')).toBeNull()
      const conn = await bridge.checkConnection()
      expect(conn.connected).toBe(true)
      expect(conn.version).toBe('2.6.6')
    } finally {
      db.close()
      await fake.close()
    }
  })

  it('activates, renames and deletes via opencode API and records calls', async () => {
    const dirs = setupDirs()
    const fake = await startFakeOpencode({ credentials: makeDefaultCredentials('http://unused') })
    const db = openDb(`${dirs.dataDir}/workbench.db`)
    const repo = new Repository(db)
    const bridge = new OpenCodeBridge(
      defaultConfig({
        dataDir: dirs.dataDir,
        opencodeStateDir: dirs.stateDir,
        opencodeDataDir: dirs.opencodeDataDir,
        opencodeBaseUrl: fake.url,
      }),
    )
    try {
      await bridge.syncAccounts(repo)
      await bridge.activate('cred-go-2', 'opencode-go', 'Go Two')
      expect(fake.state.credentials.find((c) => c.id === 'cred-go-2')?.active).toBe(true)
      expect(fake.state.credentials.find((c) => c.id === 'cred-go-1')?.active).toBe(false)
      expect(fake.state.callLog.some((c) => c.method === 'POST' && c.path === '/api/credential/cred-go-2/activate')).toBe(true)

      await bridge.rename('cred-go-2', 'Go Two Renamed')
      expect(fake.state.credentials.find((c) => c.id === 'cred-go-2')?.label).toBe('Go Two Renamed')
      expect(fake.state.callLog.some((c) => c.method === 'PATCH' && c.path === '/api/credential/cred-go-2' && JSON.stringify(c.body) === JSON.stringify({ label: 'Go Two Renamed' }))).toBe(true)

      await bridge.remove('cred-go-exp')
      expect(fake.state.credentials.some((c) => c.id === 'cred-go-exp')).toBe(false)
      expect(fake.state.callLog.some((c) => c.method === 'DELETE' && c.path === '/api/credential/cred-go-exp')).toBe(true)
    } finally {
      db.close()
      await fake.close()
    }
  })

  it('falls back to opencode auth switch CLI when API activate fails', async () => {
    const dirs = setupDirs()
    const fake = await startFakeOpencode({ credentials: makeDefaultCredentials('http://unused'), failActivate: true })
    const db = openDb(`${dirs.dataDir}/workbench.db`)
    const repo = new Repository(db)
    const cliCalls: string[][] = []
    const bridge = new OpenCodeBridge(
      defaultConfig({
        dataDir: dirs.dataDir,
        opencodeStateDir: dirs.stateDir,
        opencodeDataDir: dirs.opencodeDataDir,
        opencodeBaseUrl: fake.url,
      }),
      { cliRunner: async (args) => void cliCalls.push(args) },
    )
    try {
      await bridge.syncAccounts(repo)
      await bridge.activate('cred-go-2', 'opencode-go', 'Go Two')
      expect(cliCalls).toEqual([['auth', 'switch', 'opencode-go', 'Go Two']])
    } finally {
      db.close()
      await fake.close()
    }
  })

  it('throws a readable BridgeError when API and CLI fallback both fail', async () => {
    const dirs = setupDirs()
    const fake = await startFakeOpencode({ credentials: makeDefaultCredentials('http://unused'), failActivate: true })
    const db = openDb(`${dirs.dataDir}/workbench.db`)
    const repo = new Repository(db)
    const bridge = new OpenCodeBridge(
      defaultConfig({
        dataDir: dirs.dataDir,
        opencodeStateDir: dirs.stateDir,
        opencodeDataDir: dirs.opencodeDataDir,
        opencodeBaseUrl: fake.url,
      }),
      {
        cliRunner: async () => {
          throw new Error('cli not available')
        },
      },
    )
    try {
      await bridge.syncAccounts(repo)
      await expect(bridge.activate('cred-go-2', 'opencode-go', 'Go Two')).rejects.toBeInstanceOf(BridgeError)
      await expect(bridge.activate('cred-go-2', 'opencode-go', 'Go Two')).rejects.toThrow(/切换失败/)
    } finally {
      db.close()
      await fake.close()
    }
  })

  it('falls back to read-only opencode.db when the local API is unreachable', async () => {
    const dirs = setupDirs()
    const opencodeDb = `${dirs.opencodeDataDir}/opencode.db`
    seedOpencodeDb(opencodeDb, {
      credentials: [
        { id: 'cred-db-1', integrationId: 'opencode-go', label: 'DB Go', value: JSON.stringify({ type: 'key', key: 'db-key-1' }), active: 1 },
        {
          id: 'cred-db-2',
          integrationId: 'opencode',
          label: 'DB OAuth',
          value: JSON.stringify({ type: 'oauth', access: 'db-access', refresh: 'db-refresh', expires: 123, metadata: { orgID: 'wrk_db' } }),
          active: 0,
        },
      ],
    })
    const db = openDb(`${dirs.dataDir}/workbench.db`)
    const repo = new Repository(db)
    const config = defaultConfig({
      dataDir: dirs.dataDir,
      opencodeStateDir: dirs.stateDir,
      opencodeDataDir: dirs.opencodeDataDir,
      opencodeDbPath: opencodeDb,
      opencodeBaseUrl: 'http://127.0.0.1:1',
      opencodePassword: 'unused',
    })
    const bridge = new OpenCodeBridge(config)
    try {
      const result = await bridge.syncAccounts(repo)
      expect(result.source).toBe('db')
      const byId = Object.fromEntries(result.accounts.map((a) => [a.credentialId, a]))
      expect(byId['cred-db-1']).toMatchObject({ integrationId: 'opencode-go', credentialType: 'key', active: true })
      expect(byId['cred-db-2']).toMatchObject({ integrationId: 'opencode', credentialType: 'oauth' })
      expect(bridge.getCachedCredential('cred-db-1')).toEqual({ kind: 'key', key: 'db-key-1' })
    } finally {
      db.close()
    }
  })

  it('discovers service from service.json when no base URL override is configured', async () => {
    const dirs = setupDirs()
    const fake = await startFakeOpencode({ credentials: makeDefaultCredentials('http://unused'), password: 'pw' })
    writeServiceJson(dirs.stateDir, fake.url, 'pw')
    const config = defaultConfig({
      dataDir: dirs.dataDir,
      opencodeStateDir: dirs.stateDir,
      opencodeDataDir: dirs.opencodeDataDir,
    })
    const bridge = new OpenCodeBridge(config)
    try {
      const conn = await bridge.checkConnection()
      expect(conn).toMatchObject({ connected: true, version: '2.6.6' })
    } finally {
      await fake.close()
    }
  })
})
