import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()

function read(relative: string): string {
  return fs.readFileSync(path.join(ROOT, relative), 'utf8').replace(/\r\n/g, '\n')
}

function lines(content: string): string[] {
  return content
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

describe('Docker 部署产物契约', () => {
  it('Dockerfile 使用多阶段构建并在运行阶段以非 root 用户运行', () => {
    const dockerfile = read('Dockerfile')
    const builderMarker = 'FROM node:22-bookworm-slim AS builder'
    const runtimeMarker = 'FROM node:22-bookworm-slim AS runtime'
    expect(dockerfile).toContain(builderMarker)
    expect(dockerfile).toContain(runtimeMarker)

    const builder = dockerfile.slice(dockerfile.indexOf(builderMarker), dockerfile.indexOf(runtimeMarker))
    const runtime = dockerfile.slice(dockerfile.indexOf(runtimeMarker))

    // 构建阶段：编译工具兜底、安装依赖、构建前端与 CLI、裁剪开发依赖
    expect(builder).toMatch(/apt-get install[^\n]*python3[^\n]*make[^\n]*g\+\+/)
    expect(builder).toContain('npm ci')
    expect(builder).toContain('npm run build')
    expect(builder).toContain('npm prune --omit=dev')

    // 运行阶段：仅复制运行所需产物，不复制敏感数据或源码
    expect(runtime).toContain('COPY --from=builder --chown=node:node /app/package.json ./package.json')
    expect(runtime).toContain('COPY --from=builder --chown=node:node /app/node_modules ./node_modules')
    expect(runtime).toContain('COPY --from=builder --chown=node:node /app/dist ./dist')
    expect(runtime).not.toContain('COPY . .')
    expect(runtime).not.toMatch(/COPY[^\n]*(auth\.json|accounts\.json|channels\.json|workbench\.db|\.env)/)
    expect(runtime).toContain('USER node')
    expect(runtime).not.toMatch(/^USER root\b/m)
    expect(runtime).toMatch(/OCW_DATA_DIR=\/data/)
    expect(runtime).toMatch(/OCW_HOST=0\.0\.0\.0/)
    expect(runtime).toMatch(/OCW_PORT=4310/)
    expect(runtime).toContain('VOLUME ["/data"]')
    expect(runtime).toContain('EXPOSE 4310')
    expect(runtime).toContain('HEALTHCHECK')
    expect(runtime).toContain('/api/health')
    expect(runtime).toContain('127.0.0.1')
    expect(runtime).toContain('CMD ["node", "dist/cli.mjs", "serve"]')
  })

  it('compose.yaml 默认把端口发布到宿主机所有网卡并持久化数据卷', () => {
    const compose = read('compose.yaml')
    expect(compose).toMatch(/^name: opencode-workbench$/m)
    expect(compose).toMatch(/^\s{2}opencode-workbench:$/m)
    expect(compose).toContain('context: .')
    expect(compose).toContain('dockerfile: Dockerfile')
    expect(compose).toContain('image: opencode-workbench:latest')
    expect(compose).toContain('container_name: opencode-workbench')
    expect(compose).toContain('restart: unless-stopped')
    expect(compose).toContain('init: true')
    expect(compose).toMatch(/env_file:\s*\n\s*-\s*\.env/)
    expect(compose).toMatch(/OCW_DATA_DIR:\s*\/data/)
    expect(compose).toMatch(/OCW_HOST:\s*0\.0\.0\.0/)
    expect(compose).toMatch(/OCW_PORT:\s*"?4310"?/)
    expect(compose).toContain('- "${OCW_PUBLISH_HOST:-0.0.0.0}:${OCW_PUBLISH_PORT:-4310}:4310"')
    expect(compose).not.toContain('127.0.0.1:${OCW_PUBLISH_PORT')
    expect(compose).not.toMatch(/network_mode:\s*host/)
    expect(compose).toMatch(/- ocw-data:\/data/)
    expect(compose).toMatch(/cap_drop:\s*\n\s*-\s*ALL/)
    expect(compose).toContain('no-new-privileges:true')
    expect(compose).toContain('stop_grace_period: 20s')
    expect(compose).toMatch(/^volumes:\s*\n\s{2}ocw-data:$/m)
  })

  it('.dockerignore 与 .gitignore 排除敏感文件和数据目录', () => {
    const dockerignore = lines(read('.dockerignore'))
    for (const entry of [
      'node_modules',
      'dist',
      '.git',
      '.comet',
      '.agents',
      '.codex',
      '.dsh',
      '.workbuddy',
      '.zcode',
      '.env',
      '.env.*',
      'docs',
      'tests',
      'auth.json',
      'accounts.json',
      'channels.json',
      'workbench.db',
      'workbench.db-*',
      'data',
      'backups',
    ]) {
      expect(dockerignore).toContain(entry)
    }

    const gitignore = lines(read('.gitignore'))
    expect(gitignore).toContain('.env')
    expect(gitignore).toContain('data/')
    expect(gitignore).toContain('backups/')
    expect(gitignore).toContain('auth.json')
  })

  it('.env.example 只包含注释示例且覆盖全部部署变量', () => {
    const example = read('.env.example')
    expect(example).toContain('OCW_CONSOLE_ACCOUNTS')
    expect(example).toContain('OCW_CONSOLE_API_KEY')
    expect(example).toContain('OCW_CONSOLE_API_KEYS')
    expect(example).toContain('OCW_PUBLISH_HOST')
    expect(example).toContain('OCW_PUBLISH_PORT')
    const activeAssignments = example
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#') && /^[A-Z0-9_]+=/.test(line))
    expect(activeAssignments).toEqual([])
  })

  it('Docker 部署文档与 README 覆盖登录鉴权、远程访问、备份与安全要求', () => {
    const doc = read('docs/DEPLOY-DOCKER.md')
    for (const needle of [
      'docker compose up -d --build',
      'docker compose logs',
      'cp .env.example .env',
      '创建管理员',
      '登录',
      '0.0.0.0:4310',
      'OCW_PUBLISH_HOST',
      'ssh -N',
      'ssh -N -o ServerAliveInterval=30 -L 4310:127.0.0.1:4310',
      'proxy_set_header Host $host;',
      'X-Forwarded-Proto',
      'proxy_buffering off;',
      'proxy_read_timeout 3600s;',
      'OCW_DATA_DIR',
      'OCW_HOST',
      'OCW_PORT',
      'OCW_PUBLISH_PORT',
      'OCW_CONSOLE_ACCOUNTS',
      'OCW_CONSOLE_API_KEY',
      'OCW_CONSOLE_API_KEYS',
      'opencode-workbench_ocw-data',
      'auth.json',
      'chown 1000:1000',
      'docker compose down -v',
      'backups',
      'chmod 600',
      'status --data-dir /data',
      'watch --once --data-dir /data',
      'export --format json --data-dir /data',
      'reset-auth --data-dir /data',
      'network_mode: host',
      '安全清单',
      '故障排查',
    ]) {
      expect(doc, `DEPLOY-DOCKER.md 应包含：${needle}`).toContain(needle)
    }
    expect(doc).not.toContain('没有登录鉴权')
    expect(doc).not.toContain('禁止把端口映射改成')
    expect(doc).not.toContain('proxy_set_header Host 127.0.0.1:4310;')
    expect(doc).not.toContain('proxy_set_header Origin "";')

    const readme = read('README.md')
    expect(readme).toContain('docs/DEPLOY-DOCKER.md')
    expect(readme).toContain('docker compose up -d --build')
    expect(readme).toContain('docs/DEPLOY.md')
    expect(readme).toContain('docs/DEPLOY-BAOTA.md')
    expect(readme).toContain('创建管理员')
    expect(readme).toContain('reset-auth')
    expect(readme).toContain('0.0.0.0')
  })

  it('通用 Linux 与宝塔部署文档同步更新为登录鉴权与默认远程访问', () => {
    for (const file of ['docs/DEPLOY.md', 'docs/DEPLOY-BAOTA.md']) {
      const doc = read(file)
      for (const needle of ['创建管理员', '0.0.0.0:4310', '登录', 'reset-auth', 'X-Forwarded-Proto', 'auth.json']) {
        expect(doc, `${file} 应包含：${needle}`).toContain(needle)
      }
      expect(doc, `${file} 不应再声称没有登录鉴权`).not.toContain('没有登录鉴权')
      expect(doc, `${file} 不应再要求返回 forbidden host`).not.toContain('403 forbidden host')
      expect(doc, `${file} 不应再说仅监听 127.0.0.1`).not.toContain('仅监听 `127.0.0.1`')
    }
  })
})
