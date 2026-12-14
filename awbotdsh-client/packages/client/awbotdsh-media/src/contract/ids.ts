/**
 * 契约标识：branded 类型、生成与解析。
 *
 * 标识是跨进程/跨存储的稳定身份，字符串形状为 `<prefix>_<body>`。
 * 解析失败抛出统一错误对象（见 `./errors.ts`），不使用 `as unknown` 逃逸品牌。
 */

import { contractError } from './errors.ts'

declare const idBrand: unique symbol

/** 品牌化字符串：运行时是 string，编译期带上标识种类。 */
export type Branded<K extends string> = string & { readonly [idBrand]: K }

export type ProjectId = Branded<'ProjectId'>
export type EpisodeId = Branded<'EpisodeId'>
export type BeatId = Branded<'BeatId'>
export type AssetId = Branded<'AssetId'>
export type ArtifactId = Branded<'ArtifactId'>
export type ArtifactGroupId = Branded<'ArtifactGroupId'>
export type JobId = Branded<'JobId'>
export type JobStepId = Branded<'JobStepId'>

/** 标识种类到品牌类型的映射，解析与生成共用同一张表。 */
export interface IdKindMap {
  readonly project: ProjectId
  readonly episode: EpisodeId
  readonly beat: BeatId
  readonly asset: AssetId
  readonly artifact: ArtifactId
  readonly artifactGroup: ArtifactGroupId
  readonly job: JobId
  readonly jobStep: JobStepId
}

export type IdKind = keyof IdKindMap

export const ID_KINDS = [
  'project',
  'episode',
  'beat',
  'asset',
  'artifact',
  'artifactGroup',
  'job',
  'jobStep',
] as const satisfies readonly IdKind[]

const ID_PREFIX: Readonly<Record<IdKind, string>> = {
  project: 'prj',
  episode: 'ep',
  beat: 'beat',
  asset: 'ast',
  artifact: 'art',
  artifactGroup: 'agrp',
  job: 'job',
  jobStep: 'step',
}

const KIND_BY_PREFIX: Readonly<Record<string, IdKind | undefined>> = {
  prj: 'project',
  ep: 'episode',
  beat: 'beat',
  ast: 'asset',
  art: 'artifact',
  agrp: 'artifactGroup',
  job: 'job',
  step: 'jobStep',
}

const ID_BODY = /^[0-9a-z]{1,64}$/

/** 本地解析错误的 requestId 占位；写入 HTTP 边界时由调用方换成真实 requestId。 */
const LOCAL_REQUEST_ID = 'local'

function randomBody(): string {
  const bytes = new Uint8Array(8)
  const webCrypto = (globalThis as { crypto?: { getRandomValues?: (array: Uint8Array) => Uint8Array } }).crypto
  if (webCrypto?.getRandomValues !== undefined) webCrypto.getRandomValues(bytes)
  else
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256)
    }
  let entropy = ''
  for (const byte of bytes) entropy += byte.toString(16).padStart(2, '0')
  return `${Date.now().toString(36)}${entropy}`
}

/**
 * 生成某一种类的标识。时间前缀只保证可读性与粗略有序，分类解析不依赖它。
 */
export function newId<K extends IdKind>(kind: K): IdKindMap[K] {
  return `${ID_PREFIX[kind]}_${randomBody()}` as IdKindMap[K]
}

export const newProjectId = (): ProjectId => newId('project')
export const newEpisodeId = (): EpisodeId => newId('episode')
export const newBeatId = (): BeatId => newId('beat')
export const newAssetId = (): AssetId => newId('asset')
export const newArtifactId = (): ArtifactId => newId('artifact')
export const newArtifactGroupId = (): ArtifactGroupId => newId('artifactGroup')
export const newJobId = (): JobId => newId('job')
export const newJobStepId = (): JobStepId => newId('jobStep')

/** 不区分目标种类地判断形状，返回种类；形状不合法返回 undefined。 */
export function idKindOf(value: string): IdKind | undefined {
  const separator = value.indexOf('_')
  if (separator <= 0) return undefined
  const kind = KIND_BY_PREFIX[value.slice(0, separator)]
  if (kind === undefined) return undefined
  return ID_BODY.test(value.slice(separator + 1)) ? kind : undefined
}

export function isId<K extends IdKind>(kind: K, value: string): value is IdKindMap[K] {
  return idKindOf(value) === kind
}

/** 解析为指定种类的标识；形状或种类不符时抛 INVALID_ID。 */
export function parseId<K extends IdKind>(kind: K, raw: string, requestId: string = LOCAL_REQUEST_ID): IdKindMap[K] {
  if (!isId(kind, raw)) {
    throw contractError({
      code: 'INVALID_ID',
      message: `不是合法的 ${kind} 标识：${raw}`,
      requestId,
      details: { kind, expectedPrefix: ID_PREFIX[kind], actualKind: idKindOf(raw) ?? null },
    })
  }
  return raw as IdKindMap[K]
}

/** 非抛出版解析；形状不合法返回 undefined，供校验路径使用。 */
export function tryParseId<K extends IdKind>(kind: K, raw: string): IdKindMap[K] | undefined {
  return isId(kind, raw) ? (raw as IdKindMap[K]) : undefined
}
