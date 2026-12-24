/**
 * 产物与素材契约。
 *
 * Artifact 落盘后不可变：任何再加工都产生新的 artifactId（见 ArtifactVersion）。
 * 绑定只保存 groupId / primaryArtifactId，绝不保存文件路径。
 */

import type { ArtifactGroupId, ArtifactId, AssetId, JobId, JobStepId, ProjectId } from './ids.ts'

export type AssetKind = 'image' | 'video' | 'audio' | 'music' | 'text' | 'font' | 'other'

/** 用户导入的素材；跨项目引用只允许指向 Asset。 */
export interface Asset {
  readonly assetId: AssetId
  readonly kind: AssetKind
  readonly name: string
  readonly mime: string
  readonly bytes: number
  readonly width?: number
  readonly height?: number
  readonly durationMs?: number
  readonly createdAt: string
}

export type ArtifactKind =
  | 'image'
  | 'video'
  | 'audio'
  | 'music'
  | 'text'
  | 'subtitle'
  | 'montage'
  | 'thumbnail'
  | 'transcode'
  | 'other'

/** 候选组槽位，与 Beat 绑定槽位一一对应。 */
export type ArtifactSlot = 'firstFrame' | 'video' | 'audio' | 'music' | 'thumbnail' | 'export'

/** 生成通道：宿主模型目录、本机 ComfyUI、AIPDDCut、工具箱等。 */
export type Channel = 'host' | 'local' | 'comfyui' | 'aipddcut' | 'toolbox'

/** 生成来源；缺少 provenance 的产物不得进入候选组或绑定。 */
export interface Provenance {
  readonly provider: string
  readonly model: string
  readonly channel: Channel
  readonly paramsHash: string
  readonly promptHash: string
  readonly jobId: JobId
  readonly stepId: JobStepId
}

export type Currency = 'CNY' | 'USD'
export type CostUnit = 'call' | 'image' | 'second' | 'token' | 'clip'

export interface Cost {
  readonly currency: Currency
  readonly amount: number
  readonly unit: CostUnit
}

/** 版本谱系；产物本身不可变，升版即新的 Artifact 身份。 */
export interface ArtifactVersion {
  readonly version: number
  readonly supersedes?: ArtifactId
  readonly derivedFrom?: ArtifactId
  readonly createdAt: string
}

export interface Artifact {
  readonly artifactId: ArtifactId
  readonly projectId: ProjectId
  readonly kind: ArtifactKind
  readonly groupId?: ArtifactGroupId
  readonly version: ArtifactVersion
  /** 项目目录内相对存储键；不是宿主绝对路径，HTTP DTO 不输出。 */
  readonly file: string
  readonly mime: string
  readonly bytes: number
  readonly width?: number
  readonly height?: number
  readonly durationMs?: number
  readonly provenance: Provenance
  readonly cost?: Cost
  readonly createdAt: string
}

/** 候选组：同一槽位的多个产物，主选只引用 id。 */
export interface ArtifactGroup {
  readonly groupId: ArtifactGroupId
  readonly projectId: ProjectId
  readonly slot: ArtifactSlot
  readonly artifactIds: readonly ArtifactId[]
  readonly primaryArtifactId?: ArtifactId
}

/** Beat 绑定：只存组与主选 id，不存文件路径。 */
export interface Binding {
  readonly groupId: ArtifactGroupId
  readonly primaryArtifactId?: ArtifactId
}

export function createBinding(groupId: ArtifactGroupId, primaryArtifactId?: ArtifactId): Binding {
  return primaryArtifactId === undefined ? { groupId } : { groupId, primaryArtifactId }
}

/** 冻结已提交的产物，阻止运行时改写（类型层面已全 readonly）。 */
export function freezeArtifact(artifact: Artifact): Artifact {
  return Object.freeze(artifact)
}
