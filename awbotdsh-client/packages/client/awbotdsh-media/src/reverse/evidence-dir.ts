/**
 * 证据目录（E）句柄：manifest 与各证据文件的类型化读写。
 *
 * 目录布局见 contract.ts：manifest.json、shots.json、visual.json、audio.json、
 * finish.json、transcript.json、summary.md、sheets/ 与 claims.jsonl。
 * 读取一律做形状校验与体积上限：坏文件返回可读错误，绝不抛出解析崩溃。
 *
 * @module reverse/evidence-dir
 */
import { appendFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { EvidenceClaim, Shot } from './contract.js'

/** manifest 的 schema 标记；不同版本不互相读取。 */
export const MANIFEST_SCHEMA = 'reav/1'

/** 单个证据文件允许读取的最大字节数。 */
export const MAX_EVIDENCE_BYTES = 32 * 1024 * 1024

/** claims.jsonl 允许的最大行数。 */
export const MAX_CLAIMS = 100_000

/** 证据目录的 manifest：源、时长、尺寸、帧率与字幕来源。 */
export interface EvidenceManifest {
  readonly schema: typeof MANIFEST_SCHEMA
  /** 源：本地路径或 URL（已去掉凭据与查询串）。 */
  readonly source: string
  /** 媒体文件相对路径（若有）。 */
  readonly media?: string
  readonly title?: string
  /** 段落/章节（可选）。 */
  readonly chapters?: ReadonlyArray<{ readonly start: number; readonly end: number; readonly title?: string }>
  readonly duration: number
  readonly width: number
  readonly height: number
  readonly fps: number
  /** 字幕来源说明（内嵌轨道、旁挂文件、语音识别）。 */
  readonly captionSource?: string
  /** 是否含音轨。 */
  readonly audio?: boolean
  readonly createdAt: string
  readonly tool: string
}

/** 创建 manifest 时由调用方提供的事实（schema、时间与工具名自动补）。 */
export type ManifestFacts = Omit<EvidenceManifest, 'schema' | 'createdAt' | 'tool'>

/** 一次证据读取：成功给值，失败给可读错误。 */
export type EvidenceRead<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string }

/** 以 JSON 保存的证据文件名（不含扩展名）。 */
export type EvidenceJsonName = 'shots' | 'visual' | 'audio' | 'finish' | 'transcript'

/** 可判断是否存在的证据文件名。 */
export type EvidenceFileName = EvidenceJsonName | 'summary' | 'claims' | 'manifest'

const JSON_FILES: ReadonlySet<string> = new Set(['shots', 'visual', 'audio', 'finish', 'transcript'])

/** 证据目录句柄；所有路径都已解析为绝对路径。 */
export interface EvidenceDir {
  readonly root: string
  readonly sheetsDir: string
  readonly manifest: EvidenceManifest
  /** sheets/ 内的文件绝对路径；名字含分隔符或 `..` 时抛错。 */
  sheetPath(name: string): string
  has(name: EvidenceFileName): Promise<boolean>
  /** 写一个 JSON 证据文件（覆盖）。 */
  writeJson(name: EvidenceJsonName, value: unknown): Promise<void>
  /** 读一个 JSON 证据文件；校验为对象，坏文件返回可读错误。 */
  readJson(name: EvidenceJsonName): Promise<EvidenceRead<Record<string, unknown>>>
  writeShots(shots: readonly Shot[]): Promise<void>
  readShots(): Promise<EvidenceRead<readonly Shot[]>>
  writeSummary(markdown: string): Promise<void>
  readSummary(): Promise<EvidenceRead<string>>
  appendClaim(claim: EvidenceClaim): Promise<void>
  readClaims(): Promise<EvidenceRead<readonly EvidenceClaim[]>>
}

function isRecord (value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finite (value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function fail (error: string): { readonly ok: false; readonly error: string } {
  return { ok: false, error }
}

/** 校验 manifest 形状；纯函数。 */
export function validateManifest (value: unknown): EvidenceRead<EvidenceManifest> {
  if (!isRecord(value)) return fail('manifest.json 不是对象')
  if (value['schema'] !== MANIFEST_SCHEMA) return fail(`manifest.json 的 schema 不是 ${MANIFEST_SCHEMA}`)
  if (typeof value['source'] !== 'string' || value['source'] === '') return fail('manifest.json 缺少 source')
  for (const key of ['duration', 'width', 'height', 'fps']) {
    if (!finite(value[key]) || (value[key] as number) <= 0) return fail(`manifest.json 的 ${key} 必须是正数`)
  }
  if (value['media'] !== undefined && (typeof value['media'] !== 'string' || value['media'] === '')) return fail('manifest.json 的 media 必须是相对路径')
  for (const key of ['title', 'captionSource', 'createdAt', 'tool']) {
    if (value[key] !== undefined && typeof value[key] !== 'string') return fail(`manifest.json 的 ${key} 必须是字符串`)
  }
  if (value['audio'] !== undefined && typeof value['audio'] !== 'boolean') return fail('manifest.json 的 audio 必须是布尔值')
  if (value['chapters'] !== undefined) {
    if (!Array.isArray(value['chapters'])) return fail('manifest.json 的 chapters 必须是数组')
    for (const chapter of value['chapters']) {
      if (!isRecord(chapter) || !finite(chapter['start']) || !finite(chapter['end']) || chapter['start'] < 0 || chapter['end'] < chapter['start']) {
        return fail('manifest.json 的 chapters 每项都需要 start <= end')
      }
    }
  }
  return { ok: true, value: value as unknown as EvidenceManifest }
}

const TRANSITIONS: ReadonlySet<string> = new Set(['cut', 'dissolve', 'fade', 'wipe', 'move', 'start', 'end'])

/** 校验镜头表：按时间排序、不重叠、转场名合法；纯函数。 */
export function validateShots (value: unknown): EvidenceRead<readonly Shot[]> {
  if (!Array.isArray(value)) return fail('shots.json 不是数组')
  const shots: Shot[] = []
  let previousEnd = -1
  for (const [i, item] of value.entries()) {
    if (!isRecord(item)) return fail(`shots.json 第 ${i + 1} 项不是对象`)
    const { index, start, end, transition } = item
    if (!finite(index) || !finite(start) || !finite(end)) return fail(`shots.json 第 ${i + 1} 项缺少数字字段 index/start/end`)
    if (start < 0 || end <= start) return fail(`shots.json 第 ${i + 1} 项需要 0 <= start < end`)
    if (start < previousEnd - 1e-6) return fail(`shots.json 第 ${i + 1} 项与前一个镜头重叠`)
    if (typeof transition !== 'string' || !TRANSITIONS.has(transition)) return fail(`shots.json 第 ${i + 1} 项的 transition 不合法`)
    previousEnd = end
    shots.push({ index, start, end, transition: transition as Shot['transition'] })
  }
  if (shots.length > MAX_CLAIMS) return fail('shots.json 条目过多')
  return { ok: true, value: shots }
}

const CLAIM_KINDS: ReadonlySet<string> = new Set(['measured', 'seen', 'inferred', 'unknown'])

/** 校验一条证据命题；纯函数。 */
export function validateClaim (value: unknown): EvidenceRead<EvidenceClaim> {
  if (!isRecord(value)) return fail('claim 不是对象')
  if (typeof value['id'] !== 'string' || value['id'] === '') return fail('claim 缺少 id')
  if (typeof value['proposition'] !== 'string' || value['proposition'] === '') return fail('claim 缺少 proposition')
  if (typeof value['kind'] !== 'string' || !CLAIM_KINDS.has(value['kind'])) return fail('claim 的 kind 必须是 measured/seen/inferred/unknown')
  if (!Array.isArray(value['citations']) || !value['citations'].every(x => typeof x === 'string')) return fail('claim 的 citations 必须是字符串数组')
  if (value['spans'] !== undefined) {
    if (!Array.isArray(value['spans'])) return fail('claim 的 spans 必须是数组')
    for (const span of value['spans']) {
      if (!isRecord(span) || !finite(span['start']) || !finite(span['end']) || span['start'] < 0 || span['end'] < span['start']) {
        return fail('claim 的 spans 每项都需要 start <= end')
      }
    }
  }
  return { ok: true, value: value as unknown as EvidenceClaim }
}

/** 把名字限制在 sheets/ 内：拒绝分隔符、绝对路径与 `..`。 */
function safeSheetName (name: string): string {
  if (name === '' || name.includes('/') || name.includes('\\') || name.includes('..') || name.includes(':')) {
    throw new Error(`非法的 sheets 文件名：${name}`)
  }
  return name
}

async function readBounded (path: string, label: string): Promise<EvidenceRead<string>> {
  try {
    const info = await stat(path)
    if (!info.isFile()) return fail(`${label} 不是普通文件`)
    if (info.size > MAX_EVIDENCE_BYTES) return fail(`${label} 超过 ${Math.round(MAX_EVIDENCE_BYTES / 1024 / 1024)} MiB，拒绝读取`)
    return { ok: true, value: await readFile(path, 'utf8') }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return fail(`尚未生成 ${label}`)
    return fail(`读取 ${label} 失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

function parseJson (text: string, label: string): EvidenceRead<unknown> {
  try {
    return { ok: true, value: JSON.parse(text) as unknown }
  } catch (error) {
    return fail(`${label} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * 打开已有证据目录并校验 manifest。
 * @param root - 目录路径。
 */
export async function openEvidenceDir (root: string): Promise<EvidenceRead<EvidenceDir>> {
  const absolute = resolve(root)
  const manifestText = await readBounded(join(absolute, 'manifest.json'), 'manifest.json')
  if (!manifestText.ok) return manifestText
  const parsed = parseJson(manifestText.value, 'manifest.json')
  if (!parsed.ok) return parsed
  const manifest = validateManifest(parsed.value)
  if (!manifest.ok) return manifest
  return { ok: true, value: makeEvidenceDir(absolute, manifest.value) }
}

/**
 * 新建证据目录（含 sheets/）并写入 manifest；已存在 manifest.json 时拒绝覆盖。
 * @param root - 目录路径。
 * @param facts - 源、时长、尺寸、帧率与字幕来源等事实。
 * @param options - 时间与工具名（测试可注入）。
 */
export async function createEvidenceDir (
  root: string,
  facts: ManifestFacts,
  options: { readonly now?: () => Date; readonly tool?: string } = {},
): Promise<EvidenceDir> {
  const absolute = resolve(root)
  await mkdir(join(absolute, 'sheets'), { recursive: true })
  const manifest: EvidenceManifest = {
    schema: MANIFEST_SCHEMA,
    ...facts,
    createdAt: (options.now ?? (() => new Date()))().toISOString(),
    tool: options.tool ?? 'awbotdsh-media/reverse',
  }
  const checked = validateManifest(manifest)
  if (!checked.ok) throw new Error(checked.error)
  try {
    await writeFile(join(absolute, 'manifest.json'), JSON.stringify(checked.value, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('证据目录已有 manifest.json：不要覆盖已有证据，换一个新目录')
    throw error
  }
  return makeEvidenceDir(absolute, checked.value)
}

function makeEvidenceDir (root: string, manifest: EvidenceManifest): EvidenceDir {
  const sheetsDir = join(root, 'sheets')
  const fileOf = (name: EvidenceFileName): string => name === 'manifest' ? join(root, 'manifest.json')
    : name === 'summary' ? join(root, 'summary.md')
      : name === 'claims' ? join(root, 'claims.jsonl')
        : join(root, `${name}.json`)

  const readJson = async (name: EvidenceJsonName): Promise<EvidenceRead<Record<string, unknown>>> => {
    const text = await readBounded(fileOf(name), `${name}.json`)
    if (!text.ok) return text
    const parsed = parseJson(text.value, `${name}.json`)
    if (!parsed.ok) return parsed
    if (!isRecord(parsed.value)) return fail(`${name}.json 必须是 JSON 对象`)
    return { ok: true, value: parsed.value }
  }

  return {
    root,
    sheetsDir,
    manifest,
    sheetPath (name) {
      return join(sheetsDir, safeSheetName(name))
    },
    async has (name) {
      try {
        return (await stat(fileOf(name))).isFile()
      } catch {
        return false
      }
    },
    async writeJson (name, value) {
      if (!JSON_FILES.has(name)) throw new Error(`未知的证据文件：${name}`)
      await writeFile(fileOf(name), JSON.stringify(value) + '\n', 'utf8')
    },
    readJson,
    async writeShots (shots) {
      const checked = validateShots(shots)
      if (!checked.ok) throw new Error(checked.error)
      await writeFile(fileOf('shots'), JSON.stringify(checked.value) + '\n', 'utf8')
    },
    async readShots () {
      const text = await readBounded(fileOf('shots'), 'shots.json')
      if (!text.ok) return text
      const parsed = parseJson(text.value, 'shots.json')
      if (!parsed.ok) return parsed
      return validateShots(parsed.value)
    },
    async writeSummary (markdown) {
      await writeFile(fileOf('summary'), markdown.endsWith('\n') ? markdown : markdown + '\n', 'utf8')
    },
    async readSummary () {
      return readBounded(fileOf('summary'), 'summary.md')
    },
    async appendClaim (claim) {
      const checked = validateClaim(claim)
      if (!checked.ok) throw new Error(checked.error)
      await appendFile(fileOf('claims'), JSON.stringify(checked.value) + '\n', 'utf8')
    },
    async readClaims () {
      const text = await readBounded(fileOf('claims'), 'claims.jsonl')
      if (!text.ok) return text
      const lines = text.value.split('\n').filter(line => line.trim() !== '')
      if (lines.length > MAX_CLAIMS) return fail(`claims.jsonl 超过 ${MAX_CLAIMS} 行`)
      const claims: EvidenceClaim[] = []
      for (const [i, line] of lines.entries()) {
        const parsed = parseJson(line, `claims.jsonl 第 ${i + 1} 行`)
        if (!parsed.ok) return parsed
        const claim = validateClaim(parsed.value)
        if (!claim.ok) return fail(`claims.jsonl 第 ${i + 1} 行：${claim.error}`)
        claims.push(claim.value)
      }
      return { ok: true, value: claims }
    },
  }
}
