/**
 * ArtifactStore：项目目录内的产物存储适配器（端口 ArtifactStore 的文件实现）。
 *
 * 设计约束（docs/ARCHITECTURE.md §4.3、§5.4、§9）：
 * - 产物文件一旦写入不再修改：文件名含 artifactId 与版本号，创建使用独占标志，
 *   已存在的文件绝不覆盖（重复提交 → CONFLICT）。
 * - 提交是“文件 + 记录”：先写 payload，再写记录；记录写入失败则回收 payload，
 *   读取只认记录，因此不完整的提交不可见。
 * - 读取是只读的：记录只解析不修复，路径经 realpath 与项目内校验后才打开。
 * - 删除/清理接口显式：`purge()` 清空整个产物目录（删除项目时调用），
 *   单个产物不可删除（不可变），候选组由应用层在解除绑定后删除。
 *
 * 布局（相对项目目录）：
 *   artifacts/files/<artifactId>-v<version>.<ext>
 *   artifacts/records/<artifactId>.json
 *   artifacts/groups/<groupId>.json
 *   artifacts/bindings/<key>.json
 */

import { randomBytes } from 'node:crypto'
import { mkdir, open, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import {
  freezeArtifact,
  type Artifact,
  type ArtifactGroup,
  type ArtifactKind,
  type Binding,
  type Cost,
} from '../contract/artifact.ts'
import { parseId, type ArtifactGroupId, type ArtifactId, type ProjectId } from '../contract/ids.ts'
import { insideRoot, resolveExistingFile, resolveStoredPath, assertSafeSegment } from './artifact-paths.ts'
import { errorCodeOf, libraryError } from './errors.ts'
import { requireProvenance } from './provenance.ts'

/** 产物文档 schema 版本；破坏性变更必须升版并提供迁移。 */
export const ARTIFACT_SCHEMA_VERSION = 1

/** 单产物大小上限（安全边界，超出直接拒绝而不是截断）。 */
export const MAX_ARTIFACT_BYTES = 512 * 1024 * 1024

const ARTIFACTS_DIR = 'artifacts'
const FILES_DIR = 'files'
const RECORDS_DIR = 'records'
const GROUPS_DIR = 'groups'
const BINDINGS_DIR = 'bindings'

/* ── MIME / 大小 / 解码探测 ──────────────────────────────── */

export interface ByteProbeResult {
  readonly mime: string
  readonly bytes: number
  readonly width?: number
  readonly height?: number
  readonly durationMs?: number
}

const EXTENSION_BY_MIME: Readonly<Record<string, string>> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'audio/flac': '.flac',
  'audio/ogg': '.ogg',
  'audio/mp4': '.m4a',
  'text/plain': '.txt',
  'text/vtt': '.vtt',
}

/** 产物种类到 MIME 家族的对应关系；`other` 接受任何可探测类型。 */
const KIND_MIME_FAMILIES: Readonly<Record<ArtifactKind, readonly string[]>> = {
  image: ['image/'],
  video: ['video/'],
  audio: ['audio/'],
  music: ['audio/'],
  text: ['text/'],
  subtitle: ['text/'],
  montage: ['video/'],
  thumbnail: ['image/'],
  transcode: ['video/', 'audio/'],
  other: ['image/', 'video/', 'audio/', 'text/'],
}

function u8(bytes: Uint8Array, offset: number): number {
  return bytes[offset] ?? 0
}

function u16le(bytes: Uint8Array, offset: number): number {
  return u8(bytes, offset) + u8(bytes, offset + 1) * 0x100
}

function u16be(bytes: Uint8Array, offset: number): number {
  return u8(bytes, offset) * 0x100 + u8(bytes, offset + 1)
}

function u24le(bytes: Uint8Array, offset: number): number {
  return u8(bytes, offset) + u8(bytes, offset + 1) * 0x100 + u8(bytes, offset + 2) * 0x10000
}

function u32le(bytes: Uint8Array, offset: number): number {
  return u8(bytes, offset) + u8(bytes, offset + 1) * 0x100
    + u8(bytes, offset + 2) * 0x10000 + u8(bytes, offset + 3) * 0x1000000
}

function u32be(bytes: Uint8Array, offset: number): number {
  return u8(bytes, offset) * 0x1000000 + u8(bytes, offset + 1) * 0x10000
    + u8(bytes, offset + 2) * 0x100 + u8(bytes, offset + 3)
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  if (offset + length > bytes.length) return ''
  let text = ''
  for (let index = 0; index < length; index += 1) text += String.fromCharCode(u8(bytes, offset + index))
  return text
}

function matches(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (offset + signature.length > bytes.length) return false
  for (let index = 0; index < signature.length; index += 1) {
    if (u8(bytes, offset + index) !== signature[index]) return false
  }
  return true
}

function findAscii(bytes: Uint8Array, needle: string, from: number, to: number): number {
  const limit = Math.min(to, bytes.length) - needle.length
  for (let offset = Math.max(0, from); offset <= limit; offset += 1) {
    if (ascii(bytes, offset, needle.length) === needle) return offset
  }
  return -1
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const
const GIF_SIGNATURES = ['GIF87a', 'GIF89a'] as const

interface ProbeBody {
  readonly mime: string
  readonly width?: number
  readonly height?: number
  readonly durationMs?: number
}

function probePng(bytes: Uint8Array): ProbeBody | undefined {
  if (!matches(bytes, PNG_SIGNATURE)) return undefined
  if (bytes.length < 33 || ascii(bytes, 12, 4) !== 'IHDR') return undefined
  const width = u32be(bytes, 16)
  const height = u32be(bytes, 20)
  if (width === 0 || height === 0) return undefined
  const tail = findAscii(bytes, 'IEND', Math.max(0, bytes.length - 64), bytes.length)
  if (tail < 0) return undefined
  return { mime: 'image/png', width, height }
}

function probeJpeg(bytes: Uint8Array): ProbeBody | undefined {
  if (u8(bytes, 0) !== 0xff || u8(bytes, 1) !== 0xd8 || u8(bytes, 2) !== 0xff) return undefined
  if (bytes.length < 8 || u8(bytes, bytes.length - 2) !== 0xff || u8(bytes, bytes.length - 1) !== 0xd9) return undefined
  let width = 0
  let height = 0
  let offset = 2
  for (let scanned = 0; scanned < 32 && offset + 9 < bytes.length; scanned += 1) {
    if (u8(bytes, offset) !== 0xff) break
    const marker = u8(bytes, offset + 1)
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isFrame && width === 0) {
      height = u16be(bytes, offset + 5)
      width = u16be(bytes, offset + 7)
    }
    const size = u16be(bytes, offset + 2)
    if (size < 2) break
    offset += 2 + size
  }
  if (width === 0 || height === 0) return undefined
  return { mime: 'image/jpeg', width, height }
}

function probeGif(bytes: Uint8Array): ProbeBody | undefined {
  const header = ascii(bytes, 0, 6)
  if (!(GIF_SIGNATURES as readonly string[]).includes(header)) return undefined
  const width = u16le(bytes, 6)
  const height = u16le(bytes, 8)
  if (width === 0 || height === 0 || u8(bytes, bytes.length - 1) !== 0x3b) return undefined
  return { mime: 'image/gif', width, height }
}

function probeWebp(bytes: Uint8Array): ProbeBody | undefined {
  if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') return undefined
  const riffBytes = u32le(bytes, 4) + 8
  if (riffBytes > bytes.length) return undefined
  const chunk = ascii(bytes, 12, 4)
  if (chunk === 'VP8X') {
    const width = u24le(bytes, 24) + 1
    const height = u24le(bytes, 27) + 1
    return { mime: 'image/webp', width, height }
  }
  if (chunk === 'VP8 ') {
    if (u8(bytes, 23) !== 0x9d || u8(bytes, 24) !== 0x01 || u8(bytes, 25) !== 0x2a) return undefined
    const width = u16le(bytes, 26) & 0x3fff
    const height = u16le(bytes, 28) & 0x3fff
    if (width === 0 || height === 0) return undefined
    return { mime: 'image/webp', width, height }
  }
  if (chunk === 'VP8L') {
    if (u8(bytes, 20) !== 0x2f) return undefined
    const bits = u32le(bytes, 21)
    return { mime: 'image/webp', width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
  }
  return undefined
}

const QUICKTIME_BRANDS = new Set(['qt  '])
const AUDIO_MP4_BRANDS = new Set(['M4A ', 'M4B ', 'M4P '])

function probeIsoBmff(bytes: Uint8Array): ProbeBody | undefined {
  if (bytes.length < 16 || ascii(bytes, 4, 4) !== 'ftyp') return undefined
  const boxSize = u32be(bytes, 0)
  if (boxSize < 16 || boxSize > bytes.length) return undefined
  const brand = ascii(bytes, 8, 4)
  if (findAscii(bytes, 'moov', 0, Math.min(bytes.length, 1024 * 1024)) < 0
    && findAscii(bytes, 'mdat', 0, Math.min(bytes.length, 1024 * 1024)) < 0) {
    return undefined
  }
  if (AUDIO_MP4_BRANDS.has(brand)) return { mime: 'audio/mp4' }
  if (QUICKTIME_BRANDS.has(brand) || ascii(bytes, 8, 2) === 'qt') return { mime: 'video/quicktime' }
  return { mime: 'video/mp4' }
}

function probeWebm(bytes: Uint8Array): ProbeBody | undefined {
  if (!matches(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return undefined
  return { mime: 'video/webm' }
}

function probeMp3(bytes: Uint8Array): ProbeBody | undefined {
  const framed = u8(bytes, 0) === 0xff && (u8(bytes, 1) & 0xe0) === 0xe0
  const tagged = ascii(bytes, 0, 3) === 'ID3'
  if (!framed && !tagged) return undefined
  if (framed) {
    const layer = (u8(bytes, 1) >> 1) & 0x03
    const bitrate = (u8(bytes, 2) >> 4) & 0x0f
    const sampleRate = (u8(bytes, 2) >> 2) & 0x03
    if (layer === 0 || bitrate === 0x0f || sampleRate === 0x03) return undefined
  }
  return { mime: 'audio/mpeg' }
}

function probeWav(bytes: Uint8Array): ProbeBody | undefined {
  if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WAVE') return undefined
  const fmt = findAscii(bytes, 'fmt ', 12, Math.min(bytes.length, 4096))
  if (fmt < 0) return undefined
  const byteRate = u32le(bytes, fmt + 16)
  const data = findAscii(bytes, 'data', fmt + 16, Math.min(bytes.length, 4096))
  if (data < 0) return undefined
  const declared = u32le(bytes, data + 4)
  const dataBytes = declared > 0 && data + 8 + declared <= bytes.length ? declared : bytes.length - data - 8
  if (byteRate <= 0 || dataBytes <= 0) return undefined
  return { mime: 'audio/wav', durationMs: Math.round((dataBytes / byteRate) * 1000) }
}

function probeFlac(bytes: Uint8Array): ProbeBody | undefined {
  return ascii(bytes, 0, 4) === 'fLaC' ? { mime: 'audio/flac' } : undefined
}

function probeOgg(bytes: Uint8Array): ProbeBody | undefined {
  return ascii(bytes, 0, 4) === 'OggS' ? { mime: 'audio/ogg' } : undefined
}

/** 文本探测：前 64KB 无 NUL、无 UTF-8 替换字符（即无解码失败）。 */
function probeText(bytes: Uint8Array): ProbeBody | undefined {
  const limit = Math.min(bytes.length, 64 * 1024)
  const slice = bytes.subarray(0, limit)
  for (const byte of slice) {
    if (byte === 0) return undefined
  }
  const text = new TextDecoder('utf-8', { fatal: false }).decode(slice)
  if (text.includes('\uFFFD')) return undefined
  return { mime: text.startsWith('WEBVTT') ? 'text/vtt' : 'text/plain' }
}

const PROBES = [
  probePng,
  probeJpeg,
  probeGif,
  probeWebp,
  probeIsoBmff,
  probeWebm,
  probeMp3,
  probeWav,
  probeFlac,
  probeOgg,
] as const

/**
 * 探测字节的 MIME、大小与可解码性。
 *
 * 只按结构签名判断，不完整解码：截断、损坏或未知格式一律拒绝，
 * 避免“写进去了但打不开”的产物进入候选组。
 */
export function probeBytes(bytes: Uint8Array, label = '产物'): ByteProbeResult {
  if (bytes.length === 0) throw libraryError('VALIDATION_FAILED', `${label}为空，无法提交`)
  if (bytes.length > MAX_ARTIFACT_BYTES) {
    throw libraryError('VALIDATION_FAILED', `${label}超过大小上限 ${String(MAX_ARTIFACT_BYTES)} 字节`, {
      bytes: bytes.length,
      limit: MAX_ARTIFACT_BYTES,
    })
  }
  let body: ProbeBody | undefined
  for (const probe of PROBES) {
    body = probe(bytes)
    if (body !== undefined) break
  }
  if (body === undefined) body = probeText(bytes)
  if (body === undefined) {
    throw libraryError('VALIDATION_FAILED', `${label}格式无法识别或已损坏，未通过 MIME/解码探测`)
  }
  const base = { mime: body.mime, bytes: bytes.length }
  return {
    ...base,
    ...(body.width === undefined ? {} : { width: body.width }),
    ...(body.height === undefined ? {} : { height: body.height }),
    ...(body.durationMs === undefined ? {} : { durationMs: body.durationMs }),
  }
}

/** 校验产物种类与探测出的 MIME 家族一致。 */
export function assertKindMime(kind: ArtifactKind, mime: string, label = '产物'): void {
  const families = KIND_MIME_FAMILIES[kind]
  if (!families.some(family => mime.startsWith(family))) {
    throw libraryError('VALIDATION_FAILED', `${label}类型不匹配：${kind} 不接受 ${mime}`, { kind, mime })
  }
}

/** MIME 到落盘扩展名；未知 MIME 拒绝（探测只产出已知 MIME，走到这里说明调用方绕过探测）。 */
export function extensionForMime(mime: string): string {
  const extension = EXTENSION_BY_MIME[mime]
  if (extension === undefined) throw libraryError('VALIDATION_FAILED', `不支持的产物类型：${mime}`, { mime })
  return extension
}

/** 产物文件的相对存储键；文件名携带 id 与版本，天然唯一。 */
export function artifactFileKey(artifactId: ArtifactId, version: number, mime: string): string {
  assertSafeSegment(artifactId, 'artifactId')
  if (!Number.isSafeInteger(version) || version < 1) {
    throw libraryError('VALIDATION_FAILED', `产物版本号非法：${String(version)}`, { version })
  }
  return `${FILES_DIR}/${artifactId}-v${String(version)}${extensionForMime(mime)}`
}

function recordKeyOf(artifactId: ArtifactId): string {
  return `${RECORDS_DIR}/${assertSafeSegment(artifactId, 'artifactId')}.json`
}

function groupKeyOf(groupId: ArtifactGroupId): string {
  return `${GROUPS_DIR}/${assertSafeSegment(groupId, 'groupId')}.json`
}

function bindingKeyOf(key: string): string {
  const digest = createBindingDigest(key)
  const readable = key.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64)
  return `${BINDINGS_DIR}/${readable}-${digest}.json`
}

function createBindingDigest(key: string): string {
  // 只用于文件名去歧义，不承担安全职责：路径分隔符已被替换，摘要避免不同键撞名。
  let hash = 0x811c9dc5
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/* ── 记录解析 ───────────────────────────────────────────── */

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function corrupt(label: string): never {
  throw libraryError('INTERNAL', `${label}损坏，无法读取；请从备份恢复或重新生成产物`)
}

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function optionalPositive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function costOf(value: unknown): Cost | undefined {
  if (!isJsonObject(value)) return undefined
  const { currency, amount, unit } = value
  if (currency !== 'CNY' && currency !== 'USD') return undefined
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) return undefined
  if (unit !== 'call' && unit !== 'image' && unit !== 'second' && unit !== 'token' && unit !== 'clip') return undefined
  return { currency, amount, unit }
}

function artifactFromRecord(raw: unknown, expectedId: ArtifactId): Artifact {
  const label = `产物记录 ${expectedId}`
  if (!isJsonObject(raw) || !isJsonObject(raw.artifact)) corrupt(label)
  const doc = raw.artifact
  if (doc.artifactId !== expectedId) corrupt(label)
  if (typeof doc.projectId !== 'string' || typeof doc.kind !== 'string'
    || typeof doc.file !== 'string' || typeof doc.mime !== 'string'
    || typeof doc.bytes !== 'number' || typeof doc.createdAt !== 'string') corrupt(label)
  if (!isJsonObject(doc.version)) corrupt(label)
  const versionDoc = doc.version
  if (typeof versionDoc.version !== 'number' || !Number.isSafeInteger(versionDoc.version) || versionDoc.version < 1
    || typeof versionDoc.createdAt !== 'string') corrupt(label)
  const provenance = requireProvenance(doc.provenance, `${label} 的`)
  const version: Artifact['version'] = {
    version: versionDoc.version,
    createdAt: versionDoc.createdAt,
    ...(optionalText(versionDoc.supersedes) === undefined ? {} : { supersedes: versionDoc.supersedes as ArtifactId }),
    ...(optionalText(versionDoc.derivedFrom) === undefined ? {} : { derivedFrom: versionDoc.derivedFrom as ArtifactId }),
  }
  const groupId = optionalText(doc.groupId)
  const width = optionalPositive(doc.width)
  const height = optionalPositive(doc.height)
  const durationMs = optionalPositive(doc.durationMs)
  const cost = costOf(doc.cost)
  return freezeArtifact({
    artifactId: expectedId,
    projectId: doc.projectId as ProjectId,
    kind: doc.kind as ArtifactKind,
    ...(groupId === undefined ? {} : { groupId: groupId as ArtifactGroupId }),
    version,
    file: doc.file,
    mime: doc.mime,
    bytes: doc.bytes,
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
    ...(durationMs === undefined ? {} : { durationMs }),
    provenance,
    ...(cost === undefined ? {} : { cost }),
    createdAt: doc.createdAt,
  })
}

const GROUP_SLOTS = ['firstFrame', 'video', 'audio', 'music', 'thumbnail', 'export'] as const

function groupFromRecord(raw: unknown, expectedId: ArtifactGroupId): ArtifactGroupView {
  const label = `候选组记录 ${expectedId}`
  if (!isJsonObject(raw) || !isJsonObject(raw.group)) corrupt(label)
  const revision = raw.revision
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) corrupt(label)
  const doc = raw.group
  if (doc.groupId !== expectedId || typeof doc.projectId !== 'string') corrupt(label)
  if (typeof doc.slot !== 'string' || !(GROUP_SLOTS as readonly string[]).includes(doc.slot)) corrupt(label)
  if (!Array.isArray(doc.artifactIds)) corrupt(label)
  const artifactIds: ArtifactId[] = []
  for (const value of doc.artifactIds) {
    if (typeof value !== 'string') corrupt(label)
    artifactIds.push(value as ArtifactId)
  }
  const primary = optionalText(doc.primaryArtifactId)
  if (primary !== undefined && !artifactIds.includes(primary as ArtifactId)) corrupt(label)
  const group: ArtifactGroup = {
    groupId: expectedId,
    projectId: doc.projectId as ProjectId,
    slot: doc.slot as ArtifactGroup['slot'],
    artifactIds,
    ...(primary === undefined ? {} : { primaryArtifactId: primary as ArtifactId }),
  }
  return { group, revision }
}

function bindingFromRecord(raw: unknown, expectedKey: string): Binding {
  if (!isJsonObject(raw) || raw.key !== expectedKey || !isJsonObject(raw.binding)) corrupt(`绑定记录 ${expectedKey}`)
  const doc = raw.binding
  if (typeof doc.groupId !== 'string') corrupt(`绑定记录 ${expectedKey}`)
  parseId('artifactGroup', doc.groupId)
  const primary = optionalText(doc.primaryArtifactId)
  return primary === undefined
    ? { groupId: doc.groupId as ArtifactGroupId }
    : { groupId: doc.groupId as ArtifactGroupId, primaryArtifactId: primary as ArtifactId }
}

export interface ArtifactGroupView {
  readonly group: ArtifactGroup
  readonly revision: number
}

export interface BindingView {
  readonly key: string
  readonly binding: Binding
}

/* ── 文件写入原语 ───────────────────────────────────────── */

async function writeExclusive(path: string, data: string | Uint8Array): Promise<void> {
  let handle
  try {
    handle = await open(path, 'wx', 0o600)
  } catch (error) {
    if (errorCodeOf(error) === 'EEXIST') throw libraryError('CONFLICT', `产物文件已存在，禁止覆盖：${basename(path)}`)
    throw error
  }
  try {
    await handle.writeFile(data)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/** 文档写入：临时文件 + 原子替换；只用于可变的组/绑定索引，产物文件永远独占创建。 */
async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.tmp-${String(process.pid)}-${randomBytes(4).toString('hex')}`
  await writeFile(temp, JSON.stringify(value, null, 2) + '\n', 'utf8')
  try {
    await rename(temp, path)
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}

async function readJsonFile(path: string, label: string): Promise<unknown> {
  let text
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (errorCodeOf(error) === 'ENOENT') throw libraryError('NOT_FOUND', `${label}不存在`)
    throw error
  }
  try {
    return JSON.parse(text) as unknown
  } catch {
    corrupt(label)
  }
}

async function listJsonFiles(dir: string): Promise<string[]> {
  let rows
  try {
    rows = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (errorCodeOf(error) === 'ENOENT') return []
    throw error
  }
  return rows
    .filter(row => row.isFile() && row.name.endsWith('.json') && !row.name.includes('.tmp-'))
    .map(row => row.name)
    .sort()
}

/* ── 存储实现 ───────────────────────────────────────────── */

export class ArtifactStore {
  /** 项目目录的 realpath；所有存储键都相对它解析。 */
  readonly projectDir: string
  /** 产物根目录的 realpath（`<projectDir>/artifacts`）。 */
  readonly root: string

  private constructor(projectDir: string, root: string) {
    this.projectDir = projectDir
    this.root = root
  }

  /**
   * 打开项目内的产物目录；目录不存在时创建。
   *
   * 项目目录或产物目录经 `realpath` 后必须仍位于同一项目内，
   * 否则说明目录被符号链接替换，拒绝打开。
   */
  static async open(projectDir: string): Promise<ArtifactStore> {
    let projectReal: string
    try {
      projectReal = await realpath(resolve(projectDir))
    } catch (error) {
      if (errorCodeOf(error) === 'ENOENT') throw libraryError('NOT_FOUND', `项目目录不存在：${projectDir}`)
      throw error
    }
    const root = resolve(projectReal, ARTIFACTS_DIR)
    // 先确认产物目录本身不是指向项目外的链接，再创建子目录，避免把目录结构写到项目外。
    let rootReal: string
    try {
      rootReal = await realpath(root)
    } catch (error) {
      if (errorCodeOf(error) !== 'ENOENT') throw error
      await mkdir(root)
      rootReal = await realpath(root)
    }
    if (!insideRoot(projectReal, rootReal)) {
      throw libraryError('VALIDATION_FAILED', `产物目录必须是项目目录内的真实路径：${root}`)
    }
    for (const dir of [FILES_DIR, RECORDS_DIR, GROUPS_DIR, BINDINGS_DIR]) {
      await mkdir(join(rootReal, dir), { recursive: true })
    }
    return new ArtifactStore(projectReal, rootReal)
  }

  private absolute(key: string): string {
    return resolveStoredPath(this.root, key)
  }

  /* 产物 */

  /**
   * 提交一个产物：payload 独占写入，记录随后独占写入；记录失败回收 payload。
   *
   * 同一 artifactId 的第二次提交返回 CONFLICT，文件内容绝不被替换。
   */
  async commit(artifact: Artifact, payload: Uint8Array): Promise<Artifact> {
    parseId('artifact', artifact.artifactId)
    const filePath = this.absolute(artifact.file)
    const recordPath = this.absolute(recordKeyOf(artifact.artifactId))
    if (payload.length !== artifact.bytes) {
      throw libraryError('VALIDATION_FAILED', `产物大小与探测结果不一致：${String(payload.length)} ≠ ${String(artifact.bytes)}`)
    }
    await mkdir(dirname(filePath), { recursive: true })
    await writeExclusive(filePath, payload)
    try {
      await writeExclusive(recordPath, JSON.stringify({ schemaVersion: ARTIFACT_SCHEMA_VERSION, artifact }, null, 2) + '\n')
    } catch (error) {
      await rm(filePath, { force: true })
      throw error
    }
    return artifact
  }

  /** 读取产物记录（不读文件内容）。 */
  async readArtifact(artifactId: ArtifactId): Promise<Artifact> {
    parseId('artifact', artifactId)
    const raw = await readJsonFile(this.absolute(recordKeyOf(artifactId)), `产物记录 ${artifactId}`)
    return artifactFromRecord(raw, artifactId)
  }

  /** 只读读取产物与字节；文件路径再次经 realpath 校验。 */
  async read(artifactId: ArtifactId): Promise<{ artifact: Artifact; bytes: Uint8Array }> {
    const artifact = await this.readArtifact(artifactId)
    let path: string
    try {
      path = await resolveExistingFile(this.root, artifact.file)
    } catch (error) {
      if (errorCodeOf(error) === 'NOT_FOUND') throw libraryError('NOT_FOUND', `产物文件已丢失：${artifact.file}`)
      throw error
    }
    return { artifact, bytes: new Uint8Array(await readFile(path)) }
  }

  async listArtifacts(): Promise<Artifact[]> {
    const names = await listJsonFiles(join(this.root, RECORDS_DIR))
    const artifacts: Artifact[] = []
    for (const name of names) {
      const artifactId = name.slice(0, -'.json'.length) as ArtifactId
      artifacts.push(await this.readArtifact(artifactId))
    }
    return artifacts
  }

  /* 候选组 */

  async readGroup(groupId: ArtifactGroupId): Promise<ArtifactGroupView | undefined> {
    parseId('artifactGroup', groupId)
    let raw
    try {
      raw = await readJsonFile(this.absolute(groupKeyOf(groupId)), `候选组记录 ${groupId}`)
    } catch (error) {
      if (errorCodeOf(error) === 'NOT_FOUND') return undefined
      throw error
    }
    return groupFromRecord(raw, groupId)
  }

  /**
   * 写入候选组；`expectedRevision` 与磁盘不一致时返回 CONFLICT（乐观并发）。
   * 串行化由应用层持有，存储层只保证“读到的版本必须仍是写入依据”。
   */
  async commitGroup(group: ArtifactGroup, expectedRevision?: number): Promise<ArtifactGroupView> {
    parseId('artifactGroup', group.groupId)
    const path = this.absolute(groupKeyOf(group.groupId))
    const current = await this.readGroup(group.groupId)
    const revision = current?.revision ?? 0
    if (expectedRevision !== undefined && expectedRevision !== revision) {
      throw libraryError('CONFLICT', `候选组 ${group.groupId} 已被并发修改（磁盘版本 ${String(revision)}）`, {
        groupId: group.groupId,
        expectedRevision,
        revision,
      })
    }
    const view: ArtifactGroupView = { group, revision: revision + 1 }
    await writeJsonAtomic(path, {
      schemaVersion: ARTIFACT_SCHEMA_VERSION,
      revision: view.revision,
      group,
    })
    return view
  }

  async listGroups(): Promise<ArtifactGroupView[]> {
    const names = await listJsonFiles(join(this.root, GROUPS_DIR))
    const groups: ArtifactGroupView[] = []
    for (const name of names) {
      const groupId = name.slice(0, -'.json'.length) as ArtifactGroupId
      const view = await this.readGroup(groupId)
      if (view !== undefined) groups.push(view)
    }
    return groups
  }

  /** 删除候选组记录；引用检查由应用层完成。 */
  async removeGroup(groupId: ArtifactGroupId): Promise<boolean> {
    parseId('artifactGroup', groupId)
    try {
      await rm(this.absolute(groupKeyOf(groupId)), { force: false })
      return true
    } catch (error) {
      if (errorCodeOf(error) === 'ENOENT') return false
      throw error
    }
  }

  /* 绑定 */

  async readBinding(key: string): Promise<Binding | undefined> {
    let raw
    try {
      raw = await readJsonFile(this.absolute(bindingKeyOf(key)), `绑定记录 ${key}`)
    } catch (error) {
      if (errorCodeOf(error) === 'NOT_FOUND') return undefined
      throw error
    }
    return bindingFromRecord(raw, key)
  }

  async commitBinding(key: string, binding: Binding): Promise<Binding> {
    parseId('artifactGroup', binding.groupId)
    const path = this.absolute(bindingKeyOf(key))
    await writeJsonAtomic(path, { schemaVersion: ARTIFACT_SCHEMA_VERSION, key, binding })
    return binding
  }

  /** 解除绑定；不存在时返回 false（幂等）。 */
  async removeBinding(key: string): Promise<boolean> {
    try {
      await rm(this.absolute(bindingKeyOf(key)), { force: false })
      return true
    } catch (error) {
      if (errorCodeOf(error) === 'ENOENT') return false
      throw error
    }
  }

  async listBindings(): Promise<BindingView[]> {
    const names = await listJsonFiles(join(this.root, BINDINGS_DIR))
    const views: BindingView[] = []
    for (const name of names) {
      const raw = await readJsonFile(join(this.root, BINDINGS_DIR, name), `绑定记录 ${name}`)
      if (!isJsonObject(raw) || typeof raw.key !== 'string') corrupt(`绑定记录 ${name}`)
      views.push({ key: raw.key, binding: bindingFromRecord(raw, raw.key) })
    }
    return views
  }

  /**
   * 清理整个项目的产物（删除项目时调用，也是唯一的批量删除入口）。
   *
   * 单个产物不可删除：产物不可变，候选组先由应用层解除绑定后再删除组记录。
   */
  async purge(): Promise<{ artifacts: number; groups: number; bindings: number }> {
    const artifacts = (await listJsonFiles(join(this.root, RECORDS_DIR))).length
    const groups = (await listJsonFiles(join(this.root, GROUPS_DIR))).length
    const bindings = (await listJsonFiles(join(this.root, BINDINGS_DIR))).length
    await rm(this.root, { recursive: true, force: true })
    await mkdir(join(this.root, FILES_DIR), { recursive: true })
    await mkdir(join(this.root, RECORDS_DIR), { recursive: true })
    await mkdir(join(this.root, GROUPS_DIR), { recursive: true })
    await mkdir(join(this.root, BINDINGS_DIR), { recursive: true })
    return { artifacts, groups, bindings }
  }
}

/** 供应用层使用的槽位常量（与契约 `ArtifactSlot` 同源）。 */
export const ARTIFACT_SLOTS = GROUP_SLOTS
