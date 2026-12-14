import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import type { ServerResponse } from 'node:http'
import { join } from 'node:path'
import { readFile, rm, mkdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { fetchUrlIssue } from '../shared/url-policy.ts'
import { AppCenterError, APP_ID_PATTERN } from './manifest.ts'
import type { AppCenterEntry } from './manifest.ts'
import { loadSources, saveSources, sourceOfInput, indexCacheDir, marketDir, appsDir, type StoredSource } from './config.ts'
import { GitHubAppCenterSource, type SourceSpec } from './source.ts'
import { verifyPackage } from './install.ts'
import { AppCenterStore } from './store.ts'
import { installFromBytes, uninstallApp } from './apply.ts'
import { appendAudit } from '../core/audit.ts'
import { verifyIndexSignature } from './signature.ts'
import { clearPackageCache, packageCacheStats, prunePackageCache } from './cache.ts'

const PATH = '/api/awbotdsh/ecosystem/appcenter'
type Handler = WebRoute['handler']
type Peer = Parameters<Handler>[2]

interface PluginManagerLike {
  installBundle(
    spec: string,
    options?: { expected?: { name: string; version: string }; expectedSha256?: string; enabled?: boolean },
  ): Promise<{ application?: string; bundle?: string; version?: string; error?: unknown }>
  removeBundle(name: string): Promise<{ application?: string; error?: unknown }>
}

function pluginManagerOf(ctx: Context): PluginManagerLike | null {
  const value: unknown = ctx.get('pluginManager')
  if (typeof value !== 'object' || value === null) return null
  const row = value as Record<string, unknown>
  return typeof row.installBundle === 'function' && typeof row.removeBundle === 'function' ? value as PluginManagerLike : null
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  res.end(JSON.stringify(body))
}

function specOf(source: StoredSource): SourceSpec {
  const refKind = source.refKind ?? (source.ref ? 'branch' : 'latest')
  return { owner: source.owner, repo: source.repo, ...(source.ref ? { ref: source.ref } : {}), refKind }
}

function isRow(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

async function readAuditTail(file: string, limit = 20): Promise<Record<string, unknown>[]> {
  try {
    const raw = await readFile(file, 'utf8')
    const lines = raw.trim().split(/\r?\n/).filter(Boolean).slice(-limit)
    return lines.flatMap((line) => {
      try {
        const row = JSON.parse(line) as unknown
        return isRow(row) ? [row] : []
      } catch {
        return []
      }
    })
  } catch {
    return []
  }
}

/** 来源条目：带来源标识，便于 UI 展示与冲突提示。 */
interface SourceApp {
  source: string
  app: AppCenterEntry
}

async function readCachedApps(): Promise<{ apps: SourceApp[]; sourceErrors: string[] }> {
  const sources = await loadSources()
  const reader = new GitHubAppCenterSource({ cacheDir: indexCacheDir(), validation: { maxRuntime: 'G2' } })
  const apps: SourceApp[] = []
  const sourceErrors: string[] = []
  const seen = new Set<string>()
  for (const source of sources) {
    const label = `${source.owner}/${source.repo}`
    const cached = await reader.readCachedIndex(specOf(source)).catch(() => null)
    if (!cached) continue
    if (source.official && !source.pubKey) {
      sourceErrors.push(`${label}：官方源必须配置管理员公钥，已忽略`)
      continue
    }
    if (source.pubKey) {
      const verdict = verifyIndexSignature(cached.index, source.pubKey)
      if (!verdict.ok) {
        sourceErrors.push(`${label}：索引签名校验失败（${verdict.reason ?? 'unknown'}），已忽略该来源`)
        continue
      }
    }
    for (const app of cached.index.apps) {
      if ((app.runtime === 'G2' || app.runtime === 'G3') && !source.official) {
        sourceErrors.push(`${label}：${app.appId} 是 G2 原生插件，只能来自官方源，已忽略`)
        continue
      }
      if (seen.has(app.appId)) {
        sourceErrors.push(`${label}：${app.appId} 与已配置来源重名，已忽略`)
        continue
      }
      seen.add(app.appId)
      apps.push({ source: label, app })
    }
  }
  return { apps, sourceErrors }
}

/** 刷新一批来源；单个来源失败不影响其他来源。 */
async function refreshSources(target?: StoredSource): Promise<{ ok: number; failed: { source: string; error: string }[] }> {
  const all = await loadSources()
  const list = target ? all.filter(item => item.owner === target.owner && item.repo === target.repo) : all
  const reader = new GitHubAppCenterSource({ cacheDir: indexCacheDir(), validation: { maxRuntime: 'G2' } })
  const failed: { source: string; error: string }[] = []
  let ok = 0
  for (const source of list) {
    const label = `${source.owner}/${source.repo}`
    try {
      const result = await reader.readIndex(specOf(source))
      if (source.pubKey) {
        const verdict = verifyIndexSignature(result.index, source.pubKey)
        if (!verdict.ok) {
          failed.push({ source: label, error: `signature: ${verdict.reason ?? '签名校验失败'}` })
          continue
        }
      }
      ok += 1
    } catch (error) {
      const code = error instanceof AppCenterError ? error.code : 'source.failed'
      const message = error instanceof Error ? error.message : String(error)
      failed.push({ source: label, error: `${code}: ${message}` })
    }
  }
  return { ok, failed }
}

let sharedStoreReady: Promise<AppCenterStore> | undefined

/** 安装台账单例：所有请求共享同一实例，避免并发 upsert/remove 丢更新。 */
function storeOf (): Promise<AppCenterStore> {
  if (!sharedStoreReady) {
    const created = new AppCenterStore(marketDir())
    sharedStoreReady = created.init().then(() => created)
  }
  return sharedStoreReady
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/** 安装包下载：https + 公网地址 + 手动逐跳白名单，响应体有硬上限。 */
async function downloadPackage (url: string, maxBytes: number): Promise<Uint8Array> {
  let current = url
  for (let hop = 0; hop <= 5; hop += 1) {
    const parsed = new URL(current)
    if (parsed.protocol !== 'https:') throw new AppCenterError('package.http-blocked', `安装包只允许 https：${current}`)
    const issue = fetchUrlIssue(current)
    if (issue) throw new AppCenterError('package.host-blocked', `安装包地址不可用：${issue}`)
    const response = await fetch(current, {
      headers: { accept: 'application/octet-stream' },
      redirect: 'manual',
      signal: AbortSignal.timeout(60_000),
    })
    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => undefined)
      if (!location) throw new AppCenterError('package.redirect-invalid', '重定向缺少 location')
      current = new URL(location, current).toString()
      continue
    }
    if (!response.ok) throw new AppCenterError('package.http-error', `下载失败：HTTP ${response.status}`)
    const declared = Number(response.headers.get('content-length') ?? '0')
    if (Number.isFinite(declared) && declared > maxBytes) throw new AppCenterError('package.too-large', '安装包超过大小上限')
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength > maxBytes) throw new AppCenterError('package.too-large', '安装包超过大小上限')
    return bytes
  }
  throw new AppCenterError('package.redirect-too-many', '安装包重定向次数过多')
}

async function fetchEntry(appId: string): Promise<{ entry: AppCenterEntry; source: string; bytes: Uint8Array }> {
  const { apps } = await readCachedApps()
  const found = apps.find(item => item.app.appId === appId)
  if (!found) throw new AppCenterError('install.not-found', `目录里没有应用 ${appId}`)
  const entry = found.app
  const maxBytes = 256 * 1024 * 1024
  if (entry.size > maxBytes) throw new AppCenterError('package.too-large', '安装包超过大小上限')
  const cacheFile = join(marketDir(), 'packages', `${entry.sha256}.zip`)
  try {
    const cached = await readFile(cacheFile)
    if (cached.byteLength > 0 && cached.byteLength <= maxBytes
      && createHash('sha256').update(cached).digest('hex') === entry.sha256) {
      return { entry, source: found.source, bytes: new Uint8Array(cached) }
    }
  } catch {
    // 缓存缺失时回退到网络下载。
  }
  const bytes = await downloadPackage(entry.download, maxBytes)
  if (entry.sha256 && createHash('sha256').update(bytes).digest('hex') !== entry.sha256) {
    throw new AppCenterError('package.hash-mismatch', '安装包摘要与索引不一致')
  }
  const packages = join(marketDir(), 'packages')
  await prunePackageCache(packages, bytes.byteLength)
  await mkdir(packages, { recursive: true }).catch(() => undefined)
  await writeFile(cacheFile, bytes, { mode: 0o600 }).catch(() => undefined)
  return { entry, source: found.source, bytes }
}

async function installPlan(appId: string): Promise<Record<string, unknown>> {
  const { apps } = await readCachedApps()
  const found = apps.find(item => item.app.appId === appId)
  if (!found) throw new AppCenterError('install.not-found', `目录里没有应用 ${appId}`)
  if (found.app.runtime === 'G2') {
    return { entry: found.app, source: found.source, verification: { ok: true, errors: [] }, installable: true }
  }
  const { entry, source, bytes } = await fetchEntry(appId)
  const verification = await verifyPackage({ bytes }, { sha256: entry.sha256, size: entry.size })
  return { entry, source, verification, installable: verification.ok }
}

async function installG2(ctx: Context, entry: AppCenterEntry, source: string): Promise<Record<string, unknown>> {
  const manager = pluginManagerOf(ctx)
  if (!manager) throw new AppCenterError('g2.unavailable', '当前部署没有 pluginManager，无法安装 G2 原生插件')
  if (entry.trusted !== true) throw new AppCenterError('g2.untrusted', 'G2 原生插件必须 trusted=true')
  const packageName = entry.packageName
  if (!packageName) throw new AppCenterError('g2.package-missing', 'G2 原生插件缺少 packageName')
  const outcome = await manager.installBundle(entry.download, {
    expected: { name: packageName, version: entry.version },
    expectedSha256: entry.sha256,
    enabled: true,
  })
  if (outcome.application === 'failed') {
    throw new AppCenterError('g2.install-failed', `插件安装失败：${outcome.error === undefined ? 'unknown' : JSON.stringify(outcome.error)}`)
  }
  const store = await storeOf()
  await store.init()
  const installed = {
    appId: entry.appId,
    version: entry.version,
    sha256: entry.sha256,
    runtime: 'G2' as const,
    installedAt: new Date().toISOString(),
    sourceRepo: source,
    size: entry.size,
    entry: `plugin:${packageName}`,
    packageName,
  }
  await store.upsert(installed)
  await appendAudit(join(marketDir(), 'audit.jsonl'), { action: 'g2-install', appId: entry.appId, version: entry.version, packageName })
  return { installed, result: outcome }
}

async function removeG2(ctx: Context, record: { appId: string; packageName?: string | undefined }): Promise<Record<string, unknown>> {
  const manager = pluginManagerOf(ctx)
  if (!manager) throw new AppCenterError('g2.unavailable', '当前部署没有 pluginManager，无法卸载 G2 原生插件')
  if (!record.packageName) throw new AppCenterError('g2.package-missing', '安装记录缺少 packageName')
  const outcome = await manager.removeBundle(record.packageName)
  if (outcome.application === 'failed') {
    throw new AppCenterError('g2.remove-failed', `插件卸载失败：${outcome.error === undefined ? 'unknown' : JSON.stringify(outcome.error)}`)
  }
  const store = await storeOf()
  await store.init()
  await store.remove(record.appId)
  await appendAudit(join(marketDir(), 'audit.jsonl'), { action: 'g2-remove', appId: record.appId, packageName: record.packageName })
  return { removed: record.appId, result: outcome }
}

async function install(ctx: Context, appId: string): Promise<Record<string, unknown>> {
  const { apps } = await readCachedApps()
  const found = apps.find(item => item.app.appId === appId)
  if (!found) throw new AppCenterError('install.not-found', `目录里没有应用 ${appId}`)
  if (found.app.runtime === 'G2') return await installG2(ctx, found.app, found.source)
  const { entry, source, bytes } = await fetchEntry(appId)
  const store = await storeOf()
  const result = await installFromBytes({ entry, bytes, appsDir: appsDir(), sourceRepo: source, store, auditFile: join(marketDir(), 'audit.jsonl') })
  return { installed: result.installed, targetDir: result.targetDir, files: result.plan.files }
}

export function registerAppCenterRoutes(ctx: Context): void {
  const route: WebRoute = {
    kind: 'exact',
    path: PATH,
    auth: 'required',
    handler: async (req, res, peer: Peer) => {
      if (peer?.principal.kind !== 'owner') {
        send(res, 403, { error: '仅小世界管理员可管理应用中心' })
        return
      }
      try {
        if (req.method === 'GET') {
          const sources = await loadSources()
          const { apps, sourceErrors } = await readCachedApps()
          const store = await storeOf()
          await store.init()
          send(res, 200, {
            sources,
            apps,
            installed: store.list(),
            sourceErrors,
            audit: await readAuditTail(join(marketDir(), 'audit.jsonl')),
            cache: await packageCacheStats(join(marketDir(), 'packages')),
          })
          return
        }
        if (req.method !== 'POST') {
          send(res, 405, { error: '不支持的方法' })
          return
        }
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(Buffer.from(chunk as Uint8Array))
        const raw = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>
        const action = typeof raw.action === 'string' ? raw.action : ''

        if (action === 'add-source') {
          const source = sourceOfInput(raw)
          if (!source) {
            send(res, 400, { error: '请填写 owner/repo 形式的 GitHub 仓库地址' })
            return
          }
          if (source.official && !source.pubKey) {
            send(res, 400, { error: '官方源必须同时配置管理员公钥' })
            return
          }
          const list = await loadSources()
          const exists = list.some(item => item.owner === source.owner && item.repo === source.repo && item.ref === source.ref)
          if (!exists) await saveSources([...list, source])
          send(res, 200, { sources: await loadSources() })
          return
        }

        if (action === 'remove-source') {
          const source = sourceOfInput(raw)
          if (!source) {
            send(res, 400, { error: '缺少要移除的仓库' })
            return
          }
          const list = await loadSources()
          await saveSources(list.filter(item => !(item.owner === source.owner && item.repo === source.repo && item.ref === source.ref)))
          // 删除来源时同步清掉本地索引缓存，避免已移除的来源继续出现在目录里。
          try {
            const reader = new GitHubAppCenterSource({ cacheDir: indexCacheDir(), validation: { maxRuntime: 'G2' } })
            await rm(reader.cacheFileOf(specOf(source)), { force: true })
          } catch {
            // 缓存清理失败不影响来源删除本身。
          }
          send(res, 200, { sources: await loadSources() })
          return
        }

        if (action === 'refresh') {
          const target = sourceOfInput(raw)
          send(res, 200, await refreshSources(target ?? undefined))
          return
        }

        if (action === 'install') {
          const appId = typeof raw.appId === 'string' ? raw.appId.trim() : ''
          if (!appId) {
            send(res, 400, { error: '缺少应用标识' })
            return
          }
          send(res, 200, { result: await install(ctx, appId) })
          return
        }

        if (action === 'clear-cache') {
          await clearPackageCache(join(marketDir(), 'packages'))
          await appendAudit(join(marketDir(), 'audit.jsonl'), { action: 'cache-clear' })
          send(res, 200, { cache: { files: 0, bytes: 0 } })
          return
        }

        if (action === 'uninstall') {
          const appId = typeof raw.appId === 'string' ? raw.appId.trim() : ''
          if (!appId) {
            send(res, 400, { error: '缺少应用标识' })
            return
          }
          if (!APP_ID_PATTERN.test(appId)) {
            send(res, 400, { error: '应用标识不合法' })
            return
          }
          const store = await storeOf()
          await store.init()
          const record = store.get(appId)
          if (record?.runtime === 'G2' && record.packageName) {
            send(res, 200, { result: await removeG2(ctx, record) })
            return
          }
          send(res, 200, { result: await uninstallApp({ appId, appsDir: appsDir(), store, auditFile: join(marketDir(), 'audit.jsonl') }) })
          return
        }

        if (action === 'install-plan') {
          const appId = typeof raw.appId === 'string' ? raw.appId.trim() : ''
          if (!appId) {
            send(res, 400, { error: '缺少应用标识' })
            return
          }
          send(res, 200, { result: await installPlan(appId) })
          return
        }

        send(res, 400, { error: '未知操作' })
      } catch (error) {
        const shaped = error as { code?: unknown; message?: unknown } | null
        send(res, 400, {
          error: typeof shaped?.message === 'string' ? shaped.message : '应用中心操作失败',
          ...(typeof shaped?.code === 'string' ? { code: shaped.code } : {}),
        })
      }
    },
  }
  ctx.effect(() => ctx.webServer.register(route))
}
