/**
 * 内容包：只读扫描应用中心安装目录与本机 packs 目录，导入角色卡。
 * @module @aipdd/dsh-awbotdsh-secret-realm/packs
 */
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'

export interface PackCharacter {
  id: string
  name: string
  role?: string
  likes?: string[]
  goals?: string[]
  boundaries?: string[]
}

export interface RealmPack {
  schema: 1
  id: string
  name: string
  version: string
  characters: PackCharacter[]
  /** 读取内容包时的降级提示（例如 schemaVersion 比本插件新）；空数组表示完全兼容。 */
  warnings?: string[]
}

/** 本插件能理解的最高内容包 schema；更高的版本按已知字段尽力读取。 */
export const MAX_PACK_SCHEMA = 1

const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/
const MAX_CHARACTERS = 50

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function list(value: unknown, max: number): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map(item => item.trim().slice(0, 80)).slice(0, max) : []
}

/**
 * 校验内容包：未知字段忽略，未知 schema 版本按已知字段尽力读取并附提示。
 *
 * 只有结构无法识别（不是对象、缺 id/name/version、没有可用角色）才返回 null；
 * schema 比本插件新时保留能识别的字段，只给出可见提示，而不是整个丢弃。
 */
export function parsePack(value: unknown): RealmPack | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const id = text(row.id, 64)
  const name = text(row.name, 80)
  const version = text(row.version, 40)
  if (!ID.test(id) || !name || !version || !Array.isArray(row.characters)) return null
  const warnings: string[] = []
  const schema = row.schema
  if (typeof schema === 'number' && schema > MAX_PACK_SCHEMA) {
    warnings.push(`内容包 ${id} 的 schema 为 ${String(schema)}，比本插件支持的 ${String(MAX_PACK_SCHEMA)} 新：已按已知字段读取，未知字段被忽略`)
  } else if (schema !== undefined && schema !== MAX_PACK_SCHEMA) {
    warnings.push(`内容包 ${id} 缺少可识别的 schema：已按已知字段读取`)
  }
  const characters: PackCharacter[] = []
  for (const item of row.characters.slice(0, MAX_CHARACTERS)) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
    const entry = item as Record<string, unknown>
    const charId = text(entry.id, 64)
    const charName = text(entry.name, 80)
    if (!ID.test(charId) || !charName) continue
    characters.push({
      id: charId,
      name: charName,
      role: text(entry.role, 40),
      likes: list(entry.likes, 8),
      goals: list(entry.goals, 8),
      boundaries: list(entry.boundaries, 8),
    })
  }
  if (!characters.length) return null
  return { schema: MAX_PACK_SCHEMA, id, name, version, characters, ...(warnings.length ? { warnings } : {}) }
}

async function readPack(file: string): Promise<RealmPack | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
    return parsePack(parsed)
  } catch {
    return null
  }
}

/** 扫描应用中心 `<apps>/<appId>/<version>/realm-pack.json` 与本机 `<packs>/<name>/realm-pack.json`。 */
export async function scanPacks(dirs: readonly string[]): Promise<RealmPack[]> {
  const packs: RealmPack[] = []
  for (const root of dirs) {
    let entries: string[]
    try {
      entries = await readdir(root)
    } catch {
      continue
    }
    for (const entry of entries.slice(0, 200)) {
      const candidates = [
        join(root, entry, 'realm-pack.json'),
        join(root, entry, 'latest', 'realm-pack.json'),
      ]
      for (const file of candidates) {
        const pack = await readPack(file)
        if (pack && !packs.some(item => item.id === pack.id)) packs.push(pack)
      }
      let versions: string[] = []
      try {
        versions = await readdir(join(root, entry))
      } catch {
        continue
      }
      for (const version of versions.slice(0, 20)) {
        const pack = await readPack(join(root, entry, version, 'realm-pack.json'))
        if (pack && !packs.some(item => item.id === pack.id)) packs.push(pack)
      }
    }
  }
  return packs
}
