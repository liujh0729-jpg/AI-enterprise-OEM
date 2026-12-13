import { join } from 'node:path'
import { dshHome } from '../settings.ts'
import { readJsonFile, writeJsonFile } from '../shared/json-store.ts'
import { parseRepoSpec, type SourceRefKind } from './source.ts'

/** 生态数据根：`$DSH_HOME/awbotdsh-ecosystem`。 */
export function ecosystemRoot(): string {
  return join(dshHome(), 'awbotdsh-ecosystem')
}

/** 应用中心目录（源配置、索引缓存与安装台账）。 */
export function marketDir(): string {
  return join(ecosystemRoot(), 'market')
}

export function sourcesFile(): string {
  return join(marketDir(), 'sources.json')
}

export function indexCacheDir(): string {
  return join(marketDir(), 'index')
}

/** 应用沙箱根：`$DSH_HOME/awbotdsh-ecosystem/apps`。 */
export function appsDir(): string {
  return join(ecosystemRoot(), 'apps')
}

/** 小世界管理员添加的一个 GitHub 来源。 */
export interface StoredSource {
  owner: string
  repo: string
  ref?: string
  refKind?: SourceRefKind
  /** 可选管理员公钥（PEM 或 base64 DER）；配置后索引必须带匹配签名。 */
  pubKey?: string
  /** 官方源：索引签名强制，缺少公钥时视为无效来源。 */
  official?: boolean
}

const REF_KINDS = new Set<SourceRefKind>(['branch', 'tag', 'latest'])

function clean(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

/** 读取已保存的来源；损坏或缺省视为空列表，不抛错。 */
export async function loadSources(): Promise<StoredSource[]> {
  const raw = await readJsonFile(sourcesFile())
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: StoredSource[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const row = item as Record<string, unknown>
    const owner = clean(row.owner, 39)
    const repo = clean(row.repo, 100)
    if (!owner || !repo) continue
    const ref = clean(row.ref, 200)
    const refKind = typeof row.refKind === 'string' && REF_KINDS.has(row.refKind as SourceRefKind)
      ? row.refKind as SourceRefKind
      : undefined
    const key = `${owner}/${repo}@${refKind ?? ''}:${ref}`
    if (seen.has(key)) continue
    seen.add(key)
    const pubKey = clean(row.pubKey, 4096)
    const official = row.official === true
    out.push({
      owner, repo,
      ...(ref ? { ref } : {}),
      ...(refKind ? { refKind } : {}),
      ...(pubKey ? { pubKey } : {}),
      ...(official ? { official } : {}),
    })
    if (out.length >= 20) break
  }
  return out
}

export async function saveSources(list: StoredSource[]): Promise<void> {
  await writeJsonFile(sourcesFile(), list.map(item => ({
    owner: item.owner,
    repo: item.repo,
    ...(item.ref ? { ref: item.ref } : {}),
    ...(item.refKind ? { refKind: item.refKind } : {}),
    ...(item.pubKey ? { pubKey: item.pubKey } : {}),
    ...(item.official ? { official: item.official } : {}),
  })))
}

/** 把用户填写的仓库地址收成来源；不接受额外协议或路径。 */
export function sourceOfInput(input: Record<string, unknown>): StoredSource | null {
  const repoRaw = clean(input.repo, 300)
  const parsed = parseRepoSpec(repoRaw)
  if (!parsed) return null
  const ref = clean(input.ref, 200)
  const refKindRaw = clean(input.refKind, 16)
  const refKind = REF_KINDS.has(refKindRaw as SourceRefKind) ? refKindRaw as SourceRefKind : undefined
  const pubKey = clean(input.pubKey, 4096)
  const official = input.official === true
  return {
    ...parsed,
    ...(ref ? { ref } : {}),
    ...(refKind ? { refKind } : {}),
    ...(pubKey ? { pubKey } : {}),
    ...(official ? { official } : {}),
  }
}
