/**
 * 招标信息数据源目录：内置常用公开渠道，用户可另加自定义站点。
 * 自定义源存 <DSH_HOME>/awbotdsh-intelligent-work/tender-sources.json；内置源只读。
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pluginRoot } from '../settings.ts'
import type { TenderSource } from './types.ts'

/** 内置源：名称、站点根地址与使用说明。查询时按「站点名 关键词」组合检索。 */
export const BUILTIN_TENDER_SOURCES: readonly TenderSource[] = [
  { key: 'ccgp', name: '中国政府采购网', url: 'https://www.ccgp.gov.cn/', host: 'ccgp.gov.cn', note: '中央与地方财政资金采购公告（公开、权威，可作首选）', builtin: true },
  { key: 'ggzy', name: '全国公共资源交易平台', url: 'https://www.ggzy.gov.cn/', host: 'ggzy.gov.cn', note: '各地公共资源交易中心汇总的招标 / 中标公告', builtin: true },
  { key: 'cebpubservice', name: '中国招标投标公共服务平台', url: 'https://www.cebpubservice.com/', host: 'cebpubservice.com', note: '全国招投标公告集中发布平台', builtin: true },
  { key: 'chinabidding', name: '中国采购与招标网', url: 'https://www.chinabidding.com.cn/', host: 'chinabidding.com.cn', note: '企业招标与采购信息（部分栏目需注册）', builtin: true },
  { key: 'bidding_ceb', name: '中国建设招标网', url: 'https://www.bidcenter.com.cn/', host: 'bidcenter.com.cn', note: '工程建设类招标信息聚合', builtin: true },
  { key: 'zhaobiao', name: '招标采购导航网', url: 'https://www.okcis.cn/', host: 'okcis.cn', note: '多行业招标信息聚合（部分内容需会员）', builtin: true },
]

function customFile(): string {
  return join(pluginRoot(), 'tender-sources.json')
}

interface CustomFile {
  version: 1
  sources: TenderSource[]
  /** 用户在设置里勾选为默认启用的数据源 key；缺省时 tender 页用前两个内置源。 */
  enabled?: string[]
}

async function readFileState(): Promise<CustomFile> {
  try {
    const raw: unknown = JSON.parse(await readFile(customFile(), 'utf8'))
    const input = raw && typeof raw === 'object' ? raw as Partial<CustomFile> : {}
    return {
      version: 1,
      sources: Array.isArray(input.sources)
        ? input.sources.filter((source): source is TenderSource => Boolean(source) && typeof source.key === 'string' && typeof source.name === 'string')
        : [],
      ...(Array.isArray(input.enabled) ? { enabled: input.enabled.filter((key): key is string => typeof key === 'string') } : {}),
    }
  } catch {
    return { version: 1, sources: [] }
  }
}

async function writeFileState(state: CustomFile): Promise<void> {
  const file = customFile()
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.tmp-${process.pid}-${Date.now()}`
  await writeFile(temp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 })
  try {
    await rename(temp, file)
  } catch {
    await rm(file, { force: true })
    await rename(temp, file)
  }
}

async function readCustom(): Promise<TenderSource[]> {
  return (await readFileState()).sources
}

async function writeCustom(sources: TenderSource[]): Promise<void> {
  const state = await readFileState()
  await writeFileState({ ...state, sources })
}

/** 完整目录：内置在前，自定义在后。 */
export async function listTenderSources(): Promise<TenderSource[]> {
  return [...BUILTIN_TENDER_SOURCES.map(source => ({ ...source })), ...await readCustom()]
}

/** 默认启用的数据源 key：优先用用户保存的勾选，缺省取前两个内置源。 */
export async function getTenderEnabled(all: TenderSource[]): Promise<string[]> {
  const saved = (await readFileState()).enabled
  const valid = new Set(all.map(source => source.key))
  const filtered = (saved ?? []).filter(key => valid.has(key))
  if (filtered.length) return filtered
  return all.filter(source => source.builtin).slice(0, 2).map(source => source.key)
}

/** 保存默认启用的数据源；未知 key 直接忽略，避免设置页留下不存在的源。 */
export async function setTenderEnabled(keys: string[]): Promise<{ enabled: string[] }> {
  const all = await listTenderSources()
  const valid = new Set(all.map(source => source.key))
  const enabled = [...new Set(keys)].filter(key => valid.has(key))
  const state = await readFileState()
  await writeFileState({ ...state, enabled })
  return { enabled }
}

export async function saveTenderSource(input: { key?: unknown; name?: unknown; url?: unknown; note?: unknown }): Promise<TenderSource> {
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 60) : ''
  const url = typeof input.url === 'string' ? input.url.trim().slice(0, 300) : ''
  if (!name) throw new Error('请填写数据源名称')
  let host = ''
  try {
    const parsed = new URL(url)
    if (!/^https?:$/.test(parsed.protocol)) throw new Error('protocol')
    host = parsed.hostname
  } catch {
    throw new Error('数据源地址必须是 http/https 网址')
  }
  const sources = await readCustom()
  const key = typeof input.key === 'string' && /^[a-z0-9_-]{2,40}$/.test(input.key) ? input.key : `custom_${Date.now().toString(36)}`
  if (BUILTIN_TENDER_SOURCES.some(source => source.key === key)) throw new Error('不能覆盖内置数据源')
  const source: TenderSource = { key, name, url, host, note: typeof input.note === 'string' ? input.note.trim().slice(0, 200) : '', builtin: false }
  const index = sources.findIndex(item => item.key === key)
  if (index >= 0) sources[index] = source
  else sources.push(source)
  await writeCustom(sources)
  return source
}

export async function removeTenderSource(key: string): Promise<{ key: string; removed: boolean }> {
  if (BUILTIN_TENDER_SOURCES.some(source => source.key === key)) throw new Error('内置数据源不能删除')
  const sources = await readCustom()
  const next = sources.filter(source => source.key !== key)
  await writeCustom(next)
  return { key, removed: next.length !== sources.length }
}

/** 按 key 取选中源；未知 key 直接报错，避免静默少查。 */
export function pickTenderSources(all: TenderSource[], keys: string[]): TenderSource[] {
  if (!keys.length) return []
  const byKey = new Map(all.map(source => [source.key, source]))
  const missing = keys.filter(key => !byKey.has(key))
  if (missing.length) throw new Error(`数据源不存在：${missing.join('、')}`)
  return [...new Set(keys)].map(key => byKey.get(key) as TenderSource)
}
