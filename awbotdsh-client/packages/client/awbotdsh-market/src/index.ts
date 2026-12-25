/**
 * AWBotDSH 默认插件市场 / 技能广场（Host 半）。
 *
 * 数据源：
 *   - 技能：SkillHub 公开 API（默认 https://api.skillhub.cn），安装到 $DSH_HOME/skills。
 *   - 插件：随包 catalog.json + SkillHub 插件目录；安装走 dsh CLI（仅允许目录内固定 spec）。
 *
 * 安全：技能只写 skills 目录、拒绝路径穿越与高危内容；插件 spec 必须与目录项完全一致，
 * 不接受客户端拼接任意包名。
 */
import { execFile } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { inflateRawSync } from 'node:zlib'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import Schema from '@deepseek-ai/schemastery'
import { mergeCatalogs, readGithubCatalog, readRemoteCatalog, type CatalogPlugin, type CatalogSource } from './remote-catalog.js'
import { nextRetryDelay } from './retry.js'
import { registerMcpTools } from './mcp-tools.js'
import { appCenterDetail, listAppCenter } from './app-directory.js'

export const name = 'awbotdsh-market'
export const inject = ['tools']

export const Config = Schema.object({
  apiBase: Schema.string().default('https://api.skillhub.cn').description('SkillHub API'),
  webBase: Schema.string().default('https://skillhub.cn').description('SkillHub 站点'),
  skillsDir: Schema.string().description('技能安装目录，默认 $DSH_HOME/skills'),
  profile: Schema.string().default('desktop').description('插件安装目标 profile'),
  timeoutMs: Schema.number().default(20000).description('上游请求超时（毫秒）'),
  userAgent: Schema.string().default('AWBotDSH-Market/0.1').description('请求 UA'),
  catalogUrl: Schema.string().default('https://github.com/liujh0729-jpg/AI-enterprise-OEM/releases/latest/download/plugins-index.json').description('远程插件目录（plugins-index.json 或 catalog.json）'),
  catalogCacheMinutes: Schema.number().default(30).description('远程目录缓存分钟数'),
  catalogAllowedSpecs: Schema.string().default('https://github.com/liujh0729-jpg/AI-enterprise-OEM/releases/download/').description('允许的远程插件 spec 前缀，逗号分隔'),
  githubReleasesUrl: Schema.string().default('https://github.com/liujh0729-jpg/AI-enterprise-OEM/releases').description('GitHub releases 数据源（插件广场最高优先级；访问不通时自动退避重试）'),
  githubApiUrl: Schema.string().default('https://api.github.com/repos/liujh0729-jpg/AI-enterprise-OEM/releases').description('GitHub releases API；为空时只读 githubReleasesUrl 下的索引'),
  githubCacheMinutes: Schema.number().default(30).description('GitHub releases 数据缓存分钟数'),
  githubRetryMinutes: Schema.number().default(5).description('GitHub releases 拉取失败后最长重试间隔（分钟，指数退避封顶）'),
})

type Cfg = {
  apiBase: string
  webBase: string
  skillsDir: string | undefined
  profile: string
  timeoutMs: number
  userAgent: string
  catalogUrl: string
  catalogCacheMinutes: number
  catalogAllowedSpecs: string
  githubReleasesUrl: string
  githubApiUrl: string
  githubCacheMinutes: number
  githubRetryMinutes: number
}

/** 无类型边界（HTTP 报文、宿主服务返回值）的收窄工具。 */
type JsonObject = Record<string, unknown>

/**
 * 收窄为非数组对象。
 * @param value - 待检查的值。
 * @returns 命中的对象；数组、标量与 nullish 一律得到空对象。
 */
function record(value: unknown): JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonObject : {}
}

/**
 * 收窄为对象数组。
 * @param value - 待检查的值。
 * @returns 原数组逐元素收窄；非数组得到空数组。
 */
function records(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.map(item => record(item)) : []
}

/**
 * 把标量读成文本：假值得到空串，对象与数组得不到文本。
 * @param value - 待读取的值。
 * @returns 字符串原样返回，数字与布尔转成文本，其余得到空串。
 */
function strOf(value: unknown): string {
  if (!value) return ''
  if (typeof value === 'string') return value
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
}

type MarketPlugin = {
  name: string
  spec: string
  version: string
  description: string
  homepage?: string
  tags?: string[]
  builtin?: boolean
}

const BUNDLED_CATALOG = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../catalog.json', import.meta.url), 'utf8')) as {
      plugins: MarketPlugin[]
    }
  } catch {
    return { plugins: [] as MarketPlugin[] }
  }
})()

interface CatalogStatus {
  url: string
  fetchedAt: number | null
  stale: boolean
  error: string | null
  remote: number
  total: number
  /** GitHub releases 源的读取结果；失败时 error 非空，前端只显示一行提示。 */
  github?: {
    url: string
    fetchedAt: number | null
    stale: boolean
    error: string | null
    items: number
  }
}

type CatalogRow = MarketPlugin & { source?: CatalogSource }

/** 配置里的 spec 前缀列表，逗号或换行分隔。 */
function specPrefixes(cfg: Cfg): string[] {
  return (cfg.catalogAllowedSpecs || '')
    .split(/[,\n]/u)
    .map(value => value.trim())
    .filter(Boolean)
}

/**
 * GitHub releases 数据源：成功时条目排在最前；失败时返回空表并保留错误，
 * 不影响本地与远程目录渲染。缓存与退避由 remote-catalog 的缓存 TTL 负责。
 * @param cfg - 市场配置。
 * @param refresh - 忽略缓存 TTL 重新拉取。
 * @param offline - 只读缓存不发请求。
 * @returns 条目与状态。
 */
async function githubCatalog(cfg: Cfg, refresh = false, offline = false): Promise<{ plugins: CatalogPlugin[]; github: NonNullable<CatalogStatus['github']> }> {
  const result = await readGithubCatalog({
    url: cfg.githubReleasesUrl,
    ...(cfg.githubApiUrl ? { apiUrl: cfg.githubApiUrl } : {}),
    cacheFile: join(dshHome(), 'awbotdsh-market', 'github-catalog-cache.json'),
    ttlMs: Math.max(1, cfg.githubCacheMinutes || 30) * 60_000,
    allowedSpecPrefixes: specPrefixes(cfg),
    userAgent: cfg.userAgent,
    timeoutMs: Math.max(5_000, Math.min(cfg.timeoutMs, 30_000)),
    ...(offline ? { offline } : {}),
  }, refresh)
  return {
    plugins: result.plugins,
    github: {
      url: result.url,
      fetchedAt: result.fetchedAt,
      stale: result.stale,
      error: result.error,
      items: result.plugins.length,
    },
  }
}

/**
 * 市场目录：本地 + 远程 + GitHub releases，按来源优先级排序（GitHub 最前）。
 * @param cfg - 市场配置。
 * @param refresh - 忽略缓存 TTL 重新拉取。
 * @param offline - 只读缓存不发请求，用于插件广场首屏立即渲染。
 * @returns 合并后的条目与来源状态。
 */
async function marketCatalog(cfg: Cfg, refresh = false, offline = false): Promise<{ plugins: CatalogRow[]; status: CatalogStatus }> {
  const github = await githubCatalog(cfg, refresh, offline).catch((): { plugins: CatalogPlugin[]; github: NonNullable<CatalogStatus['github']> } => ({
    plugins: [],
    github: { url: cfg.githubReleasesUrl, fetchedAt: null, stale: false, error: 'GitHub releases 读取失败', items: 0 },
  }))
  const remote = await readRemoteCatalog({
    url: cfg.catalogUrl,
    cacheFile: join(dshHome(), 'awbotdsh-market', 'catalog-cache.json'),
    ttlMs: Math.max(1, cfg.catalogCacheMinutes || 30) * 60_000,
    allowedSpecPrefixes: specPrefixes(cfg),
    userAgent: cfg.userAgent,
    timeoutMs: Math.max(5_000, Math.min(cfg.timeoutMs, 60_000)),
    ...(offline ? { offline } : {}),
  }, refresh)
  // mergeCatalogs 已按来源排序：GitHub releases 在前，远程目录覆盖随包目录。
  const merged: CatalogRow[] = mergeCatalogs(BUNDLED_CATALOG.plugins, [...github.plugins, ...remote.plugins])
  return {
    plugins: merged,
    status: {
      url: remote.url,
      fetchedAt: remote.fetchedAt,
      stale: remote.stale,
      error: remote.error,
      remote: remote.plugins.length,
      total: merged.length,
      github: github.github,
    },
  }
}

const ENV = process.env as Record<string, string | undefined>

/**
 * 安全检查规则：命中只给出警告，不再拒绝安装。
 *
 * 产品原则是「可以报错，但不能拦截」：SKILL.md 里出现 `rm -rf "$TMPDIR"` 这类
 * 清理临时目录的正常命令也会命中「递归删除」，因此拒绝安装会把正常技能全部挡掉。
 * 真正的隔离由技能沙箱承担，界面负责把命中的规则明确展示给用户。
 */
const SECURITY_RULES: Array<[string, RegExp]> = [
  ['递归删除', /\brm\s+(?:-[a-z]*r[a-z]*f|--recursive\s+--force)\b/i],
  ['下载即执行', /\b(?:curl|wget)\b[^\n]{0,160}\|\s*(?:ba|z|da)?sh\b/i],
  ['反弹 shell', /\b(?:nc|ncat|netcat|socat)\b[^\n]{0,80}\s(?:-e|exec[:=])|\/dev\/tcp\//i],
  ['云元数据地址', /\b169\.254\.\d{1,3}\.\d{1,3}\b/],
  ['硬编码密钥', /\bAKIA[0-9A-Z]{16}\b|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ['磁盘破坏', /\b(?:mkfs|wipefs|fdisk)\b|\bdd\s+if=/i],
]

function dshHome(): string {
  return ENV.DSH_HOME || join(homedir(), '.dsh')
}

function skillRoot(cfg: Cfg): string {
  return cfg.skillsDir || join(dshHome(), 'skills')
}

function profileDir(cfg: Cfg): string {
  return join(dshHome(), 'profiles', cfg.profile)
}

function httpBase(cfg: Cfg): string {
  return (cfg.apiBase || '').replace(/\/+$/, '')
}

async function fetchJson(cfg: Cfg, url: string): Promise<JsonObject> {
  const res = await fetch(url, {
    headers: { accept: 'application/json', 'user-agent': cfg.userAgent },
    signal: AbortSignal.timeout(cfg.timeoutMs),
  })
  if (!res.ok) throw new Error(`上游返回 HTTP ${res.status}`)
  return record(await res.json())
}

async function fetchBytes(cfg: Cfg, url: string): Promise<Buffer> {
  const res = await fetch(url, {
    headers: { accept: '*/*', 'user-agent': cfg.userAgent },
    signal: AbortSignal.timeout(Math.max(cfg.timeoutMs, 60000)),
  })
  if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

function parseSlug(raw: unknown): string {
  const text = strOf(raw).trim().replace(/^@/, '')
  const slug = text.includes('/') ? text.split('/').filter(Boolean).pop() || '' : text
  if (!/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(slug)) throw new Error('无效技能 slug')
  return slug.toLowerCase()
}

function safeRel(raw: unknown): string {
  const path = strOf(raw).replace(/\\/g, '/')
  if (!path || path.startsWith('/') || /^[A-Za-z]:/.test(path)) throw new Error('技能包路径不安全')
  const parts = path.split('/')
  if (parts.some(part => !part || part === '.' || part === '..')) throw new Error('技能包路径不安全')
  return path
}

/** 最小 zip 读取：中央目录优先，兼容 store/deflate；拒绝 ZIP64 与越界。 */
function unzip(buf: Buffer): Record<string, Buffer> {
  const LOCAL = 0x04034b50
  const CENTRAL = 0x02014b50
  const EOCD = 0x06054b50
  const out: Record<string, Buffer> = {}
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i -= 1) {
    if (buf.readUInt32LE(i) === EOCD) {
      eocd = i
      break
    }
  }
  const inflate = (data: Buffer, method: number, name: string) => {
    if (method === 0) return Buffer.from(data)
    if (method !== 8) throw new Error(`不支持的压缩方法：${name}`)
    return inflateRawSync(data)
  }
  if (eocd >= 0) {
    const count = buf.readUInt16LE(eocd + 10)
    let offset = buf.readUInt32LE(eocd + 16)
    for (let i = 0; i < count; i += 1) {
      if (buf.readUInt32LE(offset) !== CENTRAL) throw new Error('不是有效的 zip 包')
      const method = buf.readUInt16LE(offset + 10)
      const compSize = buf.readUInt32LE(offset + 20)
      const nameLen = buf.readUInt16LE(offset + 28)
      const extraLen = buf.readUInt16LE(offset + 30)
      const commentLen = buf.readUInt16LE(offset + 32)
      const localOff = buf.readUInt32LE(offset + 42)
      const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString('utf8')
      offset += 46 + nameLen + extraLen + commentLen
      if (!name || name.endsWith('/')) continue
      if (buf.readUInt32LE(localOff) !== LOCAL) throw new Error(`zip 条目损坏：${name}`)
      const ln = buf.readUInt16LE(localOff + 26)
      const le = buf.readUInt16LE(localOff + 28)
      const start = localOff + 30 + ln + le
      out[name] = inflate(buf.subarray(start, start + compSize), method, name)
    }
    return out
  }
  let offset = 0
  while (offset + 30 <= buf.length) {
    const sig = buf.readUInt32LE(offset)
    if (sig === CENTRAL || sig === EOCD) break
    if (sig !== LOCAL) throw new Error('不是有效的 zip 包')
    const flags = buf.readUInt16LE(offset + 6)
    const method = buf.readUInt16LE(offset + 8)
    const compSize = buf.readUInt32LE(offset + 18)
    const nameLen = buf.readUInt16LE(offset + 26)
    const extraLen = buf.readUInt16LE(offset + 28)
    const name = buf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8')
    if (flags & 0x8) throw new Error('zip 缺少中央目录')
    const start = offset + 30 + nameLen + extraLen
    if (start + compSize > buf.length) throw new Error('zip 已截断')
    if (name && !name.endsWith('/')) out[name] = inflate(buf.subarray(start, start + compSize), method, name)
    offset = start + compSize
  }
  return out
}

function normalizeZip(files: Record<string, Buffer>): Record<string, Buffer> {
  const names = Object.keys(files)
  if (!names.length) return {}
  const first = String(names[0]).split('/')[0]
  const shared = names.every(name => name.split('/')[0] === first)
  const prefix = shared && names.every(name => name.includes('/')) ? `${first}/` : ''
  const out: Record<string, Buffer> = {}
  for (const [name, body] of Object.entries(files)) {
    const rel = prefix && name.startsWith(prefix) ? name.slice(prefix.length) : name
    if (!rel || rel.endsWith('/')) continue
    out[safeRel(rel)] = body
  }
  return out
}

/**
 * 扫描技能内容并返回命中的规则标签。
 * @param content - SKILL.md 文本。
 * @returns 命中的规则标签；空数组表示没有命中。
 */
function scanSkill(content: string): string[] {
  const hits: string[] = []
  for (const [label, re] of SECURITY_RULES) {
    if (re.test(content)) hits.push(label)
  }
  return hits
}

function installedSlugs(cfg: Cfg): Set<string> {
  const root = skillRoot(cfg)
  if (!existsSync(root)) return new Set()
  return new Set(
    readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
      .map(entry => entry.name),
  )
}

/**
 * DSH 只接受小写字母/数字/连字符的技能名；SkillHub 包常用中文标题做 name，
 * 会导致技能被文件系统 provider 静默忽略。安装时把 name 归一到 slug。
 */
function withSkillSlug(text: string, slug: string): string {
  const name = slug.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'skill'
  const front = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!front) {
    return `---\nname: ${name}\ndescription: ${JSON.stringify(text.slice(0, 200))}\n---\n${text}`
  }
  const body = (front[1] || '').replace(/^\s*name\s*:.*$/im, `name: ${name}`)
  const next = /^\s*name\s*:/im.test(body) ? body : `name: ${name}\n${body}`
  return text.replace(front[0], `---\n${next}\n---`)
}

function parseSkillMeta(text: string): { name: string; description: string } {
  let name = ''
  let description = ''
  const front = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (front) {
    for (const line of (front[1] || '').split(/\r?\n/)) {
      const pair = line.match(/^\s*(name|description|whenToUse|when-to-use)\s*:\s*(.*)\s*$/i)
      if (!pair) continue
      const key = String(pair[1]).toLowerCase()
      const value = (pair[2] || '').trim().replace(/^(['"])(.*)\1$/, '$2')
      if (key === 'name') name = value
      if (key === 'description') description = value
    }
  }
  if (!name) name = (text.match(/^#\s+(.+)$/m) || [])[1] || ''
  return { name: name.slice(0, 80), description: description.slice(0, 300) }
}

/** 一个已安装技能行：市场目录与 Agent 目录共用的展示与删除面。 */
type SkillRow = {
  slug: string
  name: string
  description: string
  path: string
  updatedAt: string
  bytes?: number
  source?: string
  managed?: boolean
  removable?: boolean
}

function listInstalledSkills(cfg: Cfg): SkillRow[] {
  const root = skillRoot(cfg)
  if (!existsSync(root)) return []
  const out: SkillRow[] = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const file = join(root, entry.name, 'SKILL.md')
    if (!existsSync(file)) continue
    const stat = statSync(file)
    const meta = parseSkillMeta(readFileSync(file, 'utf8'))
    let title = ''
    try {
      title = strOf(record(JSON.parse(readFileSync(join(root, entry.name, '.awbotdsh.json'), 'utf8'))).name)
    } catch {
      title = ''
    }
    out.push({
      slug: entry.name,
      name: title || meta.name || entry.name,
      description: meta.description,
      path: join(root, entry.name),
      bytes: stat.size,
      updatedAt: stat.mtime.toISOString(),
    })
  }
  return out
}

async function searchSkills(cfg: Cfg, query: string, limit = 24) {
  const params = new URLSearchParams()
  if (query) params.set('keyword', query)
  params.set('sortBy', query ? 'score' : 'downloads')
  params.set('order', 'desc')
  params.set('page', '1')
  params.set('pageSize', String(Math.max(1, Math.min(80, limit))))
  const body = await fetchJson(cfg, `${httpBase(cfg)}/api/skills?${params.toString()}`)
  if (body.code !== 0 || !body.data) throw new Error(strOf(body.message) || 'SkillHub 返回错误')
  const installed = installedSlugs(cfg)
  const data = record(body.data)
  const items = records(data.skills)
    .map(raw => ({
      slug: strOf(raw.slug) || strOf(record(raw.namespace).publicSlug),
      name: strOf(raw.name) || strOf(raw.slug),
      description: (strOf(raw.description_zh) || strOf(raw.description)).slice(0, 300),
      category: strOf(raw.category),
      version: strOf(raw.version),
      downloads: Number(raw.downloads) || 0,
      installed: installed.has(strOf(raw.slug)),
      pageUrl: `${(cfg.webBase || '').replace(/\/+$/, '')}/skills/${encodeURIComponent(strOf(raw.slug))}`,
    }))
    .filter(item => item.slug !== '')
  return { items, total: Number(data.total) || items.length }
}

/** Import a local skill: a ZIP package or a single SKILL.md/Markdown file. */
type ImportedSkill = {
  imported: true
  slug: string
  name: string
  path: string
  files: number
  filename: string
  /** 安全检查命中的规则标签；命中只提示，不阻止安装。 */
  warnings: string[]
}

function importSkill(cfg: Cfg, rawSlug: unknown, data: unknown, filename?: unknown): ImportedSkill {
  const slug = parseSlug(rawSlug)
  const buf = Buffer.from(strOf(data), 'base64')
  if (!buf.length) throw new Error('没有收到技能文件内容')
  if (buf.length > 20 * 1024 * 1024) throw new Error('技能包不能超过 20MB')
  const isZip = buf[0] === 0x50 && buf[1] === 0x4b
  let files: Record<string, Buffer> = isZip ? normalizeZip(unzip(buf)) : { 'SKILL.md': buf }
  const skillKey = files['SKILL.md'] !== undefined
    ? 'SKILL.md'
    : Object.keys(files).filter(key => key.endsWith('/SKILL.md')).sort((a, b) => a.split('/').length - b.split('/').length)[0]
  if (!skillKey) throw new Error('技能包缺少 SKILL.md')
  const prefix = skillKey.slice(0, -'SKILL.md'.length)
  if (prefix) {
    const stripped: Record<string, Buffer> = {}
    for (const [key, body] of Object.entries(files)) {
      if (key.startsWith(prefix)) stripped[key.slice(prefix.length)] = body
    }
    files = stripped
  }
  const entry = files['SKILL.md']
  if (entry === undefined) throw new Error('技能包缺少 SKILL.md')
  const original = entry.toString('utf8')
  const warnings = scanSkill(original)
  const meta = parseSkillMeta(original)
  files['SKILL.md'] = Buffer.from(withSkillSlug(original, slug), 'utf8')
  const root = resolve(skillRoot(cfg))
  mkdirSync(root, { recursive: true })
  const staging = join(root, `.staging-${slug}-${process.pid}-${Date.now()}`)
  const target = resolve(root, slug)
  if (!target.startsWith(root + sep)) throw new Error('拒绝路径穿越')
  try {
    for (const [rel, body] of Object.entries(files)) {
      const dest = join(staging, rel)
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, body)
    }
    writeFileSync(join(staging, '.awbotdsh.json'), JSON.stringify({ slug, name: meta.name || slug }, null, 2))
    rmSync(target, { recursive: true, force: true })
    renameSync(staging, target)
  } catch (error) {
    rmSync(staging, { recursive: true, force: true })
    throw error
  }
  return {
    imported: true, slug, name: meta.name || slug, path: target,
    files: Object.keys(files).length, filename: strOf(filename), warnings,
  }
}

type InstalledSkill = {
  slug: string
  name: string
  version: string
  path: string
  files: number
  /** 安全检查命中的规则标签；命中只提示，不阻止安装。 */
  warnings: string[]
}

async function installSkill(cfg: Cfg, rawSlug: unknown, version?: unknown): Promise<InstalledSkill> {
  const slug = parseSlug(rawSlug)
  const ver = strOf(version).trim()
  if (ver && !/^[0-9a-z][0-9a-z._+-]{0,31}$/i.test(ver)) throw new Error('无效版本号')
  const url = `${httpBase(cfg)}/api/v1/download?slug=${encodeURIComponent(slug)}${ver ? `&version=${encodeURIComponent(ver)}` : ''}&source=dsh`
  const buf = await fetchBytes(cfg, url)
  if (buf.subarray(0, 2).toString() !== 'PK') throw new Error('下载内容不是 zip 包')
  const files = normalizeZip(unzip(buf))
  if (!files['SKILL.md']) throw new Error('技能包缺少 SKILL.md')
  const text = files['SKILL.md'].toString('utf8')
  const warnings = scanSkill(text)
  files['SKILL.md'] = Buffer.from(withSkillSlug(text, slug), 'utf8')
  const root = resolve(skillRoot(cfg))
  mkdirSync(root, { recursive: true })
  const staging = join(root, `.staging-${slug}-${process.pid}-${Date.now()}`)
  const target = resolve(root, slug)
  if (!target.startsWith(root + sep)) throw new Error('拒绝路径穿越')
  try {
    for (const [rel, body] of Object.entries(files)) {
      const dest = join(staging, rel)
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, body)
    }
    rmSync(target, { recursive: true, force: true })
    renameSync(staging, target)
  } catch (err) {
    rmSync(staging, { recursive: true, force: true })
    throw err
  }
  const meta = parseSkillMeta(text)
  try {
    writeFileSync(join(target, '.awbotdsh.json'), JSON.stringify({ slug, name: meta.name || slug }, null, 2))
  } catch {
    /* 标题元信息写失败不影响技能本身 */
  }
  return { slug, name: meta.name || slug, version: ver, path: target, files: Object.keys(files).length, warnings }
}

type SkillRemoval = { removed: boolean; hidden?: boolean }

async function uninstallSkill(cfg: Cfg, rawSlug: unknown, source?: unknown, host?: Context): Promise<SkillRemoval> {
  const slug = parseSlug(rawSlug)
  const kind = strOf(source).trim()
  if (kind === 'bundled') {
    const registry = host === undefined ? undefined : host.get('skills', false) as SkillsRegistryService | undefined
    const skill = await registry?.get?.(slug)
    const locator = strOf(record(skill).path)
    if (!locator) { hideSkill(slug); return { removed: true, hidden: true } }
    const dir = resolve(locator, '..')
    if (dir.split(/[/]/).pop() !== slug) throw new Error('内置技能路径校验失败，已拒绝删除')
    rmSync(dir, { recursive: true, force: true })
    return { removed: true }
  }
  const root = resolve(kind === 'user-agents' ? join(process.env.DSH_AGENTS_HOME || join(homedir(), '.agents'), 'skills') : skillRoot(cfg))
  const target = resolve(root, slug)
  if (!target.startsWith(root + sep)) throw new Error('拒绝路径穿越')
  if (!existsSync(target)) return { removed: false }
  rmSync(target, { recursive: true, force: true })
  return { removed: true }
}

function hiddenSkillsFile(): string { return join(dshHome(), 'awbotdsh-kb', 'skills-hidden.json') }
function readHiddenSkills(): Set<string> {
  try {
    const raw = record(JSON.parse(readFileSync(hiddenSkillsFile(), 'utf8')))
    return new Set(Array.isArray(raw.slugs) ? raw.slugs.map(item => strOf(item)) : [])
  } catch {
    return new Set()
  }
}
function hideSkill(slug: string): void {
  const hidden = readHiddenSkills()
  hidden.add(slug)
  mkdirSync(dirname(hiddenSkillsFile()), { recursive: true })
  writeFileSync(hiddenSkillsFile(), JSON.stringify({ slugs: [...hidden] }, null, 2))
}

function listAgentSkills(): SkillRow[] {
  const root = join(process.env.DSH_AGENTS_HOME || join(homedir(), '.agents'), 'skills')
  if (!existsSync(root)) return []
  const out: SkillRow[] = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const file = join(root, entry.name, 'SKILL.md')
    if (!existsSync(file)) continue
    const meta = parseSkillMeta(readFileSync(file, 'utf8'))
    out.push({
      slug: entry.name,
      name: entry.name,
      description: meta.description,
      source: 'user-agents',
      path: join(root, entry.name),
      updatedAt: statSync(file).mtime.toISOString(),
      managed: false,
      removable: true,
    })
  }
  return out
}

function readInstalledPlugins(cfg: Cfg): Record<string, string> {
  try {
    const raw = record(JSON.parse(readFileSync(join(profileDir(cfg), 'package.json'), 'utf8')))
    const deps = record(raw.dependencies)
    return Object.fromEntries(Object.entries(deps).filter(([, spec]) => typeof spec === 'string')) as Record<
      string,
      string
    >
  } catch {
    return {}
  }
}

function pluginCards(
  catalog: ReadonlyArray<CatalogRow>,
  installed: Record<string, string>,
  availability: Map<string, string> = new Map(),
): Array<CatalogRow & { installed: boolean }> {
  return catalog.map((item) => {
    const state = availability.get(item.name)
    return {
      ...item,
      installed: state === undefined ? Boolean(installed[item.name]) : state !== 'missing',
    }
  })
}

/** 以插件管理器的真实清单判断“已安装”，避免目录里未落地的占位项被当成可打开。 */
async function bundleAvailability(ctx?: Context): Promise<Map<string, string>> {
  try {
    const manager = ctx === undefined
      ? undefined
      : ctx.get('pluginManager', false) as PluginManagerService | undefined
    const list = await manager?.listBundles?.()
    return new Map(
      records(list).map(bundle => [strOf(bundle.name), strOf(bundle.availability)]),
    )
  } catch {
    return new Map()
  }
}

type RemotePluginRow = {
  name: string
  owner: string
  fullName: string
  description: string
  stars: number
  repositoryUrl: string
  installable: false
  source: 'skillhub'
}

async function searchRemotePlugins(cfg: Cfg, query: string): Promise<RemotePluginRow[]> {
  const params = new URLSearchParams()
  if (query) params.set('q', query)
  params.set('scope', 'verified')
  params.set('sort', 'stars')
  params.set('page', '1')
  params.set('page_size', '24')
  try {
    const body = await fetchJson(cfg, `${httpBase(cfg)}/api/v1/plugins?${params.toString()}`)
    return records(body.items)
      .map(raw => ({
        name: strOf(raw.name),
        owner: strOf(raw.owner),
        fullName: strOf(raw.fullName) || `${strOf(raw.owner)}/${strOf(raw.name)}`,
        description: strOf(raw.description).slice(0, 300),
        stars: Number(raw.stars) || 0,
        repositoryUrl: strOf(raw.repositoryUrl),
        installable: false as const,
        source: 'skillhub' as const,
      }))
      .filter(item => item.name !== '' && item.owner !== '')
  } catch {
    return []
  }
}

function dshCommand(spec: string, profile: string): { bin: string; args: string[]; cwd?: string } {
  const override = (ENV.AWBOTDSH_DSH_BIN || '').trim()
  if (override) return { bin: override, args: ['plugin', '--profile', profile, 'add', spec] }
  const resourcesPath = electronResourcesPath()
  const runtime = join(resourcesPath, 'runtime', 'cli', 'bin', process.platform === 'win32' ? 'dsh.cmd' : 'dsh')
  if (resourcesPath !== '' && existsSync(runtime)) {
    return { bin: runtime, args: ['plugin', '--profile', profile, 'add', spec] }
  }
  const root = fileURLToPath(new URL('../../../../', import.meta.url))
  const cli = join(root, 'apps', 'cli', 'src', 'bin.ts')
  if (existsSync(cli)) {
    return { bin: process.execPath, args: ['--import', 'tsx/esm', cli, 'plugin', '--profile', profile, 'add', spec], cwd: root }
  }
  throw new Error('找不到 DSH CLI：请从桌面安装包运行，或用 dsh plugin --profile ' + profile + ' add ' + spec + ' 手动安装')
}

/** Electron 注入的资源根目录；纯 Node 进程下为空串。 */
function electronResourcesPath(): string {
  return strOf((process as { resourcesPath?: unknown }).resourcesPath)
}

function parseNpmSpec(spec: string): { name: string; version: string } | null {
  const match = /^(@[^/]+\/[^@/]+|[^@/]+)(?:@(.+))?$/.exec((spec || '').trim())
  if (!match) return null
  return { name: String(match[1]), version: (match[2] || '').trim() }
}

function extractTar(buf: Buffer, dest: string): void {
  let offset = 0
  while (offset + 512 <= buf.length) {
    const rawName = buf.subarray(offset, offset + 100).toString('utf8').replace(/ .*$/s, '')
    if (!rawName) break
    const sizeText = buf.subarray(offset + 124, offset + 136).toString('utf8').replace(/ .*$/s, '').trim()
    const size = parseInt(sizeText || '0', 8) || 0
    const type = buf[offset + 156]
    const prefix = buf.subarray(offset + 345, offset + 500).toString('utf8').replace(/ .*$/s, '')
    let name = prefix ? prefix + '/' + rawName : rawName
    const dataStart = offset + 512
    offset = dataStart + Math.ceil(size / 512) * 512
    if (type !== 0 && type !== 48) continue
    name = name.replace(/^package\//, '')
    const target = resolve(dest, name)
    if (!target.startsWith(resolve(dest) + sep)) throw new Error('安装包路径越界')
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, buf.subarray(dataStart, dataStart + size))
  }
}

/** 宿主侧的技能注册表（`skills`），只声明本文件读取的成员。 */
interface SkillsRegistryService {
  get?(slug: string): Promise<unknown>
  list?(options: Record<string, unknown>): Promise<unknown>
}

/** 宿主侧的插件管理器（`pluginManager`），只声明本文件读取的成员。 */
interface PluginManagerService {
  listBundles?(): Promise<unknown>
}

/** 宿主侧的凭据服务（`credentials`），只声明本文件读取的成员。 */
interface CredentialsService {
  resolve?(name: string): Promise<unknown>
}

/** 宿主侧的设置服务（`settings`），只声明本文件写入用到的成员。 */
interface SettingsService {
  mutate(section: string, operations: Array<Record<string, unknown>>): Promise<unknown>
}

/** 宿主侧的默认模型服务（`agentDefaultModel`），只声明本文件读取的成员。 */
interface AgentDefaultModelService {
  currentSelection?(): { provider?: unknown; model?: unknown } | undefined
  saveSelection?(selection: { provider: string; model: string }): Promise<unknown>
}

/** 平台侧的 profile 上下文（`profileContext`），只声明本文件读取的成员。 */
interface ProfileContextService {
  readonly name?: unknown
}

/** 宿主侧的 HTTP 服务（`webServer`），只声明本文件注册路由用到的成员。 */
interface WebServerService {
  register(route: {
    kind: 'exact'
    path: string
    handler(req: IncomingMessage, res: ServerResponse): void
  }): unknown
}

/** 凭据服务的事件面（`credentials/reference-updated`），只声明本文件订阅的事件。 */
interface CredentialEventService {
  on(event: 'credentials/reference-updated', listener: (ref: string) => void): () => boolean
}

/** 市场工具的统一输出声明：返回无损 JSON，模型侧按缩进文本渲染。 */
const jsonOutput: {
  schema: { type: 'json' }
  render(args: unknown, value: unknown): Array<{ type: 'text'; text: string }>
} = {
  schema: { type: 'json' },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
}

type InstalledPlugin = {
  installed: true
  name: string
  version: string
  restartRequired: boolean
}

async function installNpm(spec: string, cfg: Cfg): Promise<InstalledPlugin> {
  const parsed = parseNpmSpec(spec)
  if (!parsed) throw new Error('无法解析插件包名')
  const metaUrl = 'https://registry.npmmirror.com/' + (parsed.name.startsWith('@') ? parsed.name.replace('/', '%2F') : parsed.name)
  const metaRes = await fetch(metaUrl, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30000) })
  if (!metaRes.ok) throw new Error(`读取插件信息失败 HTTP ${metaRes.status}`)
  const meta = record(await metaRes.json())
  const version = parsed.version || strOf(record(meta['dist-tags']).latest)
  const info = record(record(meta.versions)[version])
  const tarball = strOf(record(info.dist).tarball)
  if (tarball === '') throw new Error('找不到插件版本 ' + version)
  const tarRes = await fetch(tarball, { signal: AbortSignal.timeout(120000) })
  if (!tarRes.ok) throw new Error(`下载插件失败 HTTP ${tarRes.status}`)
  const tar = gunzipSync(Buffer.from(await tarRes.arrayBuffer()))
  const root = profileDir(cfg)
  const nodeModules = join(root, 'node_modules')
  const dest = join(nodeModules, parsed.name)
  const staging = join(nodeModules, `.staging-${Date.now()}`)
  await mkdir(staging, { recursive: true })
  try {
    extractTar(tar, staging)
    await rm(dest, { recursive: true, force: true })
    await mkdir(dirname(dest), { recursive: true })
    await rename(staging, dest)
  } catch (error) {
    await rm(staging, { recursive: true, force: true })
    throw error
  }
  const manifestPath = join(root, 'package.json')
  const manifest = record(JSON.parse(await readFile(manifestPath, 'utf8')))
  const dependencies = record(manifest.dependencies)
  dependencies[parsed.name] = version
  manifest.dependencies = dependencies
  try {
    const installed = record(JSON.parse(await readFile(join(dest, 'package.json'), 'utf8')))
    if (record(installed.dsh).bundle) {
      const dsh = record(manifest.dsh)
      const dshProfile = record(dsh.profile)
      const bundles: string[] = Array.isArray(dshProfile.bundles)
        ? dshProfile.bundles.map(item => strOf(item))
        : []
      if (!bundles.includes(parsed.name)) bundles.push(parsed.name)
      dshProfile.bundles = bundles
      dsh.profile = dshProfile
      manifest.dsh = dsh
    }
  } catch {
    /* 没有 bundle 声明的客户端插件只登记依赖 */
  }
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
  return { installed: true, name: parsed.name, version, restartRequired: true }
}

async function installPlugin(cfg: Cfg, rawName: unknown) {
  const name = strOf(rawName).trim()
  const catalog = (await marketCatalog(cfg)).plugins
  const item = catalog.find(entry => entry.name === name || entry.spec === name)
  if (!item) throw new Error('插件不在默认市场清单内')
  if (!item.spec) throw new Error('该插件尚未发布，当前仅展示')
  if (readInstalledPlugins(cfg)[item.name]) return { installed: true, name: item.name, restartRequired: false }
  const run = (bin: string, args: string[], cwd?: string): Promise<void> =>
    new Promise<void>((resolveRun, rejectRun) => {
      execFile(
        bin,
        args,
        { cwd: cwd || undefined, timeout: 15 * 60_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024, shell: process.platform === 'win32' && /[.](?:cmd|bat)$/i.test(bin) },
        (error, stdout, stderr) => {
          if (error) rejectRun(new Error('安装失败：' + (stderr || stdout || error.message).slice(0, 500)))
          else resolveRun()
        },
      )
    })
  if (parseNpmSpec(item.spec)) return installNpm(item.spec, cfg)
  const command = dshCommand(item.spec, cfg.profile)
  await run(command.bin, command.args, command.cwd)
  return { installed: true, name: item.name, restartRequired: true }
}

/** 宿主侧的工具注册表（`tools`），只声明本文件读取的成员。 */
interface ToolRegistryService {
  getAll?(): ReadonlyArray<{ name?: string; description?: string; parameters?: unknown }>
}

/** 一条供 MCP Hub 展示的 MCP 工具。 */
type McpToolEntry = { name: string; rawName: string; description: string; parameters: Record<string, unknown> }

/**
 * 列出某个 MCP 服务器注册到宿主的工具。
 *
 * MCP 工具由 mcp-client 以 `mcp__<server>__<tool>` 的公开名注册；这里按前缀过滤，
 * 返回原始工具名、描述与参数 schema，供 MCP Hub 弹层展示调用方式。
 * @param host - 宿主上下文；缺失时得到空列表。
 * @param server - MCP 服务器名。
 * @returns 工具行，按名称排序。
 */
function listMcpTools(host: Context | undefined, server: string): Array<McpToolEntry> {
  if (server === '') return []
  const registry = host?.get('tools', false) as ToolRegistryService | undefined
  const prefix = `mcp__${server}__`
  return (registry?.getAll?.() ?? [])
    .map(tool => ({ name: strOf(tool.name), description: strOf(tool.description), parameters: record(tool.parameters) }))
    .filter(tool => tool.name.startsWith(prefix))
    .map(tool => ({ ...tool, rawName: tool.name.slice(prefix.length) }))
    .sort((left, right) => left.rawName.localeCompare(right.rawName))
}

async function readBody(req: IncomingMessage): Promise<JsonObject> {
  return new Promise((resolveBody) => {
    let raw = ''
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8')

    })
    req.on('end', () => {
      try {
        resolveBody(record(JSON.parse(raw || '{}')))
      } catch {
        resolveBody({})
      }
    })
    req.on('error', () =>{  resolveBody({}) })
  })
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

async function handleApi(req: IncomingMessage, res: ServerResponse, cfg: Cfg, host?: Context) {
  try {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const body = req.method === 'POST' ? await readBody(req) : {}
    const method = strOf(body.method) || url.searchParams.get('method') || 'skills.search'
    if (method === 'skills.search') {
      const query = (strOf(body.query) || url.searchParams.get('query') || '').trim()
      sendJson(res, 200, { ok: true, ...(await searchSkills(cfg, query, Number(body.limit) || 24)) }); return
    }
    if (method === 'skills.install') {
      sendJson(res, 200, { ok: true, ...(await installSkill(cfg, body.slug, body.version)) }); return
    }
    if (method === 'skills.list') {
      const managed: SkillRow[] = listInstalledSkills(cfg).map(item => ({ ...item, managed: true, removable: true }))
      const discovered: SkillRow[] = []
      try {
        const registry = host === undefined ? undefined : host.get('skills', false) as SkillsRegistryService | undefined
        const list = await registry?.list?.({})
        for (const skill of records(list)) {
          const name = strOf(skill.name)
          if (name === '' || managed.some(row => row.slug === name)) continue
          discovered.push({
            slug: name,
            name,
            description: strOf(skill.description),
            source: strOf(skill.source) || strOf(skill.provider) || 'system',
            path: strOf(skill.path),
            updatedAt: '',
            managed: false,
            removable: true,
          })
        }
      } catch {
        /* 核心技能目录不可读时只返回市场安装项 */
      }
      const seen = new Set([...managed, ...discovered].map(row => row.slug))
      for (const skill of listAgentSkills()) {
        const slug = skill.slug
        if (seen.has(slug)) continue
        seen.add(slug)
        discovered.push(skill)
      }
      const hidden = readHiddenSkills()
      const items = [...managed, ...discovered].filter(row => !hidden.has(row.slug))
      sendJson(res, 200, { ok: true, items, skillsDir: skillRoot(cfg) }); return
    }
    if (method === 'skills.import') {
      sendJson(res, 200, { ok: true, ...(importSkill(cfg, body.slug, body.data, body.filename)) }); return
    }
    if (method === 'skills.uninstall') {
      sendJson(res, 200, { ok: true, ...(await uninstallSkill(cfg, body.slug, body.source, host)) }); return
    }
    if (method === 'plugins.search') {
      const query = strOf(body.query).trim().toLowerCase()
      const availability = await bundleAvailability(host)
      // GitHub releases 源最前；每行带 source，前端再按 source 稳定排序作为双保险。
      const catalog = await marketCatalog(cfg, body.refresh === true)
      const local = pluginCards(catalog.plugins, readInstalledPlugins(cfg), availability).filter(
        item => !query || `${item.name} ${item.description} ${(item.tags || []).join(' ')}`.toLowerCase().includes(query),
      )
      const remote = await searchRemotePlugins(cfg, query)
      const seen = new Set(local.map(item => item.name))
      sendJson(res, 200, {
        ok: true,
        items: [...local, ...remote.filter(item => !seen.has(item.name))],
        catalog: catalog.status,
      }); return
    }
    // 插件广场首屏：只读本地目录缓存与 GitHub 缓存，不等 SkillHub 远程目录，保证先有内容可渲染。
    if (method === 'plugins.searchLocal') {
      const query = strOf(body.query).trim().toLowerCase()
      const availability = await bundleAvailability(host)
      const catalog = await marketCatalog(cfg, false, true)
      const items = pluginCards(catalog.plugins, readInstalledPlugins(cfg), availability).filter(
        item => !query || `${item.name} ${item.description} ${(item.tags || []).join(' ')}`.toLowerCase().includes(query),
      )
      sendJson(res, 200, { ok: true, items, catalog: catalog.status }); return
    }
    if (method === 'plugins.catalog') {
      const catalog = await marketCatalog(cfg, body.refresh === true)
      sendJson(res, 200, { ok: true, catalog: catalog.status, items: catalog.plugins }); return
    }
    if (method === 'plugins.refreshCatalog') {
      const catalog = await marketCatalog(cfg, true)
      sendJson(res, 200, { ok: true, catalog: catalog.status, items: catalog.plugins }); return
    }
    if (method === 'plugins.install') {
      sendJson(res, 200, { ok: true, ...(await installPlugin(cfg, body.name)) }); return
    }
    if (method === 'plugins.installed') {
      sendJson(res, 200, { ok: true, dependencies: readInstalledPlugins(cfg) }); return
    }
    if (method === 'mcp.tools') {
      sendJson(res, 200, { ok: true, items: listMcpTools(host, strOf(body.server)) }); return
    }
    if (method === 'apps.list') {
      sendJson(res, 200, { ok: true, ...(await listAppCenter(body, cfg.timeoutMs)) }); return
    }
    if (method === 'apps.detail') {
      sendJson(res, 200, { ok: true, item: await appCenterDetail(strOf(body.clientId), cfg.timeoutMs) }); return
    }
    sendJson(res, 404, { ok: false, error: '未知操作' }); return
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) }); return
  }
}

/** Pull the live AIPDD model catalog instead of trusting a hardcoded list. */
async function syncAipddModels(ctx: Context): Promise<void> {
  const credentials = ctx.get('credentials', false) as CredentialsService | undefined
  const settings = ctx.get('settings', false) as SettingsService | undefined
  if (credentials === undefined || settings === undefined) return
  let key = ''
  try {
    const resolved = await credentials.resolve?.('AIPDD_API_KEY')
    key = strOf(record(resolved).value)
  } catch {
    return
  }
  if (!key) return
  const response = await fetch('https://api.aipdd.work/v1/models', {
    headers: { authorization: 'Bearer ' + key, accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  })
  if (!response.ok) return
  const data = record(await response.json().catch(() => null))
  const list = Array.isArray(data.data) ? records(data.data) : records(data.models)
  const models = list
    .map(item => ({ id: strOf(item.id) || strOf(item.name), name: strOf(item.name) || strOf(item.display_name) || strOf(item.id) }))
    .filter(item => item.id !== '')
  if (!models.length) return
  await settings.mutate('llm-pi-ai', [{
    op: 'set',
    path: ['providers', 'aipdd'],
    value: {
      displayName: 'AIPDD',
      apiKeyEnv: 'AIPDD_API_KEY',
      api: 'openai-completions',
      baseURL: 'https://api.aipdd.work/v1',
      models,
    },
  }])
  try {
    const defaults = ctx.get('agentDefaultModel', false) as AgentDefaultModelService | undefined
    const current = defaults?.currentSelection?.()
    if (current?.provider === 'aipdd' && !models.some(model => model.id === current.model)) {
      await defaults?.saveSelection?.({ provider: 'aipdd', model: models[0]?.id ?? '' })
    }
  } catch {
    /* 默认模型写入失败时保留用户当前选择 */
  }
}

export function apply(ctx: Context, config: Cfg): void {
  ctx.inject(['settings', 'credentials'], child => child.effect(() => {
    void syncAipddModels(child).catch((error: unknown) => {
      child.logger.warn('AIPDD 模型目录同步失败: ' + strOf(record(error).message || error))
    })
    const events = child as unknown as CredentialEventService
    return events.on('credentials/reference-updated', (ref: string) => {
      if (ref === 'AIPDD_API_KEY') void syncAipddModels(child).catch(() => undefined)
    })
  }))
  const profileContext = ctx.get('profileContext', false) as ProfileContextService | undefined
  const cfg: Cfg = {
    apiBase: config.apiBase || 'https://api.skillhub.cn',
    webBase: config.webBase || 'https://skillhub.cn',
    skillsDir: config.skillsDir,
    profile: strOf(profileContext?.name) || config.profile || 'desktop',
    timeoutMs: config.timeoutMs || 20000,
    userAgent: config.userAgent || 'AWBotDSH-Market/0.1',
    catalogUrl: config.catalogUrl || 'https://github.com/liujh0729-jpg/AI-enterprise-OEM/releases/latest/download/plugins-index.json',
    catalogCacheMinutes: config.catalogCacheMinutes || 30,
    catalogAllowedSpecs: config.catalogAllowedSpecs || 'https://github.com/liujh0729-jpg/AI-enterprise-OEM/releases/download/',
    githubReleasesUrl: config.githubReleasesUrl || 'https://github.com/liujh0729-jpg/AI-enterprise-OEM/releases',
    githubApiUrl: config.githubApiUrl || 'https://api.github.com/repos/liujh0729-jpg/AI-enterprise-OEM/releases',
    githubCacheMinutes: config.githubCacheMinutes || 30,
    githubRetryMinutes: config.githubRetryMinutes || 5,
  }
  // 预热远程目录：失败时只保留内置目录，不阻塞插件页。
  void marketCatalog(cfg).catch(() => undefined)
  // GitHub 访问不通时后台按指数退避重试；一旦可访问就停止重试，列表按优先级重新合并。
  void ctx.effect(() => {
    let attempt = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let disposed = false
    const schedule = (): void => {
      if (disposed) return
      const wait = nextRetryDelay(attempt, cfg.githubRetryMinutes || 5)
      timer = setTimeout(() => {
        void (async () => {
          let failed = true
          try {
            const catalog = await marketCatalog(cfg, true)
            failed = Boolean(catalog.status.github?.error)
          } catch {
            failed = true
          }
          if (!failed) return
          attempt += 1
          schedule()
        })()
      }, wait)
      timer.unref()
    }
    schedule()
    return () => {
      disposed = true
      if (timer !== undefined) clearTimeout(timer)
    }
  })

  ctx.tools.register(
    defineTool({
      name: 'awbotdsh_market_skills',
      description: '搜索或浏览 SkillHub 技能，返回技能卡片数据；安装请用 awbotdsh_market_install_skill。',
      parameters: {
        query: { type: 'string', description: '关键词；省略则浏览热门技能' },
        limit: { type: 'number', description: '返回数量，默认 24' },
      },
      output: jsonOutput,
      async execute(args) {
        const result = await searchSkills(cfg, strOf(args.query).trim(), Number(args.limit) || 24)
        return { ...result, cards: result.items }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'awbotdsh_market_install_skill',
      description: '按 slug 安装 SkillHub 技能到本机 $DSH_HOME/skills；安装前会做本地安全检查。',
      parameters: {
        slug: { type: 'string', description: '技能 slug' },
        version: { type: 'string', description: '可选版本' },
      },
      output: jsonOutput,
      async execute(args) {
        return installSkill(cfg, args.slug, args.version)
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'awbotdsh_market_installed_skills',
      description: '列出本机已安装技能。',
      parameters: {},
      output: jsonOutput,
      // oxlint-disable-next-line typescript/require-await -- execute 契约要求返回 Promise；保持 async 以便同步抛错转为拒绝
      async execute() {
        return { items: listInstalledSkills(cfg), skillsDir: skillRoot(cfg) }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'awbotdsh_market_uninstall_skill',
      description: '卸载本机已安装技能。用户点名后调用。',
      parameters: { slug: { type: 'string', description: '技能 slug' } },
      output: jsonOutput,
      async execute(args) {
        return await uninstallSkill(cfg, args.slug)
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'awbotdsh_market_plugins',
      description: '搜索默认插件市场与 SkillHub 插件目录。',
      parameters: { query: { type: 'string', description: '关键词；省略则返回默认清单' } },
      output: jsonOutput,
      async execute(args) {
        const query = strOf(args.query).trim().toLowerCase()
        const catalog = await marketCatalog(cfg)
        const local = pluginCards(catalog.plugins, readInstalledPlugins(cfg)).filter(
          item =>
            !query || `${item.name} ${item.description} ${(item.tags || []).join(' ')}`.toLowerCase().includes(query),
        )
        const remote = await searchRemotePlugins(cfg, query)
        const seen = new Set(local.map(item => item.name))
        return { items: [...local, ...remote.filter(item => !seen.has(item.name))] }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'awbotdsh_market_install_plugin',
      description: '安装默认市场清单内的插件；安装后需要重启 AWBotDSH。',
      parameters: { name: { type: 'string', description: '清单内的包名' } },
      output: jsonOutput,
      async execute(args) {
        return installPlugin(cfg, args.name)
      },
    }),
  )

  // MCP 管理：每个动作一个独立工具；settings / mcpManager 在执行时按需解析。
  registerMcpTools(ctx)

  ctx.inject(['webServer'], (child) => {
    const webServer = child.get('webServer', false) as WebServerService | undefined
    webServer?.register({
      kind: 'exact',
      path: '/awbotdsh-market',
      handler: (req, res) => void handleApi(req, res, cfg, ctx),
    })
  })
}
