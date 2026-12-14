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
}

const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/
const MAX_CHARACTERS = 50

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function list(value: unknown, max: number): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map(item => item.trim().slice(0, 80)).slice(0, max) : []
}

/** 校验内容包；任何字段不合法返回 null。 */
export function parsePack(value: unknown): RealmPack | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  if (row.schema !== 1) return null
  const id = text(row.id, 64)
  const name = text(row.name, 80)
  const version = text(row.version, 40)
  if (!ID.test(id) || !name || !version || !Array.isArray(row.characters)) return null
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
  return characters.length ? { schema: 1, id, name, version, characters } : null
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
