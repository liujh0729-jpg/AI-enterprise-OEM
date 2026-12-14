/**
 * ArtifactLibrary：产物与候选组的应用用例（创建、版本、分组、主选、绑定）。
 *
 * 规则（docs/ARCHITECTURE.md §3.1、§4.3）：
 * - Artifact 落盘后不可变；再加工产生新的 artifactId 与版本号，旧文件不动。
 * - 没有 provenance 的产物不得进入候选组或绑定；每个入口都重新校验。
 * - 主选变更只经 `setPrimary`，组内串行执行并校验版本，避免并发丢失更新。
 * - 绑定只保存 groupId / primaryArtifactId，绝不保存文件路径。
 */

import {
  freezeArtifact,
  type Artifact,
  type ArtifactGroup,
  type ArtifactKind,
  type ArtifactSlot,
  type ArtifactVersion,
  type Binding,
  type Cost,
  type Provenance,
} from '../contract/artifact.ts'
import {
  newArtifactGroupId,
  newArtifactId,
  parseId,
  type ArtifactGroupId,
  type ArtifactId,
  type ProjectId,
} from '../contract/ids.ts'
import {
  ARTIFACT_SLOTS,
  ArtifactStore,
  artifactFileKey,
  assertKindMime,
  probeBytes,
  type ArtifactGroupView,
  type BindingView,
} from './artifact-store.ts'
import { libraryError } from './errors.ts'
import { requireProvenance } from './provenance.ts'

export interface ArtifactLibraryOptions {
  /** 项目目录；产物落在 `<projectDir>/artifacts`。 */
  readonly projectDir: string
  /** 时钟注入点，默认系统时间；只用于测试可重复性。 */
  readonly now?: () => Date
}

export interface CreateArtifactInput {
  readonly projectId: ProjectId
  readonly kind: ArtifactKind
  readonly provenance: Provenance
  readonly bytes: Uint8Array
  /** 适配器声明的 MIME；提供时必须与探测结果一致。 */
  readonly mime?: string
  /** 加入的候选组；调用方需保证该组属于同一项目。 */
  readonly groupId?: ArtifactGroupId
  readonly cost?: Cost
}

export interface CommitVersionInput {
  /** 被取代的已提交产物。 */
  readonly supersedes: ArtifactId
  readonly provenance: Provenance
  readonly bytes: Uint8Array
  /** 省略时沿用被取代产物的种类。 */
  readonly kind?: ArtifactKind
  readonly mime?: string
  /** 省略时沿用被取代产物记录里的 groupId；事后才加入的候选组需显式传入。 */
  readonly groupId?: ArtifactGroupId
  /** 派生来源（缩略图/转码等），与被取代关系分开记录。 */
  readonly derivedFrom?: ArtifactId
  readonly cost?: Cost
}

export interface GroupInput {
  readonly projectId: ProjectId
  readonly slot: ArtifactSlot
  readonly artifactIds?: readonly ArtifactId[]
  readonly primaryArtifactId?: ArtifactId
}

export interface BindInput {
  /** 引用键，例如 `<beatId>:firstFrame`；由调用方定义，库内只做文件名安全处理。 */
  readonly key: string
  readonly groupId: ArtifactGroupId
  /** 省略时使用候选组当前主选。 */
  readonly primaryArtifactId?: ArtifactId
}

export interface ReadArtifactResult {
  readonly artifact: Artifact
  readonly bytes: Uint8Array
}

export class ArtifactLibrary {
  private readonly store: ArtifactStore
  private readonly clock: () => Date
  /** 按候选组 / 绑定键串行化写操作，同进程内读改写不交叉。 */
  private readonly queues = new Map<string, Promise<void>>()

  private constructor(store: ArtifactStore, clock: () => Date) {
    this.store = store
    this.clock = clock
  }

  static async open(options: ArtifactLibraryOptions): Promise<ArtifactLibrary> {
    return new ArtifactLibrary(await ArtifactStore.open(options.projectDir), options.now ?? (() => new Date()))
  }

  /** 时序写入队列：前一次失败不影响后一次，队列空闲后自动释放。 */
  private serialize<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(key) ?? Promise.resolve()
    const run = previous.then(work, work)
    const tail = run.then(() => undefined, () => undefined)
    this.queues.set(key, tail)
    void tail.then(() => {
      if (this.queues.get(key) === tail) this.queues.delete(key)
    })
    return run
  }

  /* ── 产物 ─────────────────────────────────────────────── */

  /**
   * 创建一个产物（版本 1）。
   *
   * 先做 provenance、MIME/大小/解码校验，再独占写文件与记录；
   * 传入 `groupId` 时以“加入候选组”结束，加入规则与 `addToGroup` 完全一致。
   */
  async createArtifact(input: CreateArtifactInput): Promise<Artifact> {
    parseId('project', input.projectId)
    const provenance = requireProvenance(input.provenance)
    const probe = probeBytes(input.bytes)
    assertKindMime(input.kind, probe.mime)
    if (input.mime !== undefined && input.mime !== probe.mime) {
      throw libraryError('VALIDATION_FAILED', `产物 MIME 与内容不一致：声明 ${input.mime}，探测 ${probe.mime}`, {
        declared: input.mime,
        detected: probe.mime,
      })
    }
    const artifactId = newArtifactId()
    const createdAt = this.clock().toISOString()
    const artifact = freezeArtifact({
      artifactId,
      projectId: input.projectId,
      kind: input.kind,
      ...(input.groupId === undefined ? {} : { groupId: input.groupId }),
      version: { version: 1, createdAt },
      file: artifactFileKey(artifactId, 1, probe.mime),
      mime: probe.mime,
      bytes: probe.bytes,
      ...(probe.width === undefined ? {} : { width: probe.width }),
      ...(probe.height === undefined ? {} : { height: probe.height }),
      ...(probe.durationMs === undefined ? {} : { durationMs: probe.durationMs }),
      provenance,
      ...(input.cost === undefined ? {} : { cost: input.cost }),
      createdAt,
    })
    await this.store.commit(artifact, input.bytes)
    if (input.groupId === undefined) return artifact
    await this.addToGroup(input.groupId, artifactId)
    return artifact
  }

  /**
   * 提交一个新版本：产生新的 artifactId 与独立文件，被取代产物保持原样。
   *
   * 不自动切换主选——主选只经 `setPrimary`，避免重新生成悄悄替换用户选择。
   */
  async commitVersion(input: CommitVersionInput): Promise<Artifact> {
    const previous = await this.store.readArtifact(input.supersedes)
    const provenance = requireProvenance(input.provenance)
    const probe = probeBytes(input.bytes)
    const kind = input.kind ?? previous.kind
    assertKindMime(kind, probe.mime)
    if (input.mime !== undefined && input.mime !== probe.mime) {
      throw libraryError('VALIDATION_FAILED', `产物 MIME 与内容不一致：声明 ${input.mime}，探测 ${probe.mime}`, {
        declared: input.mime,
        detected: probe.mime,
      })
    }
    const versionNumber = previous.version.version + 1
    const artifactId = newArtifactId()
    const createdAt = this.clock().toISOString()
    const groupId = input.groupId ?? previous.groupId
    const version: ArtifactVersion = {
      version: versionNumber,
      supersedes: previous.artifactId,
      createdAt,
      ...(input.derivedFrom === undefined ? {} : { derivedFrom: input.derivedFrom }),
    }
    const artifact = freezeArtifact({
      artifactId,
      projectId: previous.projectId,
      kind,
      ...(groupId === undefined ? {} : { groupId }),
      version,
      file: artifactFileKey(artifactId, versionNumber, probe.mime),
      mime: probe.mime,
      bytes: probe.bytes,
      ...(probe.width === undefined ? {} : { width: probe.width }),
      ...(probe.height === undefined ? {} : { height: probe.height }),
      ...(probe.durationMs === undefined ? {} : { durationMs: probe.durationMs }),
      provenance,
      ...(input.cost === undefined ? {} : { cost: input.cost }),
      createdAt,
    })
    await this.store.commit(artifact, input.bytes)
    if (groupId !== undefined) await this.addToGroup(groupId, artifactId)
    return artifact
  }

  /** 只读读取产物与字节。 */
  async read(artifactId: ArtifactId): Promise<ReadArtifactResult> {
    return this.store.read(artifactId)
  }

  async listArtifacts(): Promise<Artifact[]> {
    return this.store.listArtifacts()
  }

  /* ── 候选组 ───────────────────────────────────────────── */

  /** 新建候选组；成员必须是同项目、带完整 provenance 的已提交产物。 */
  async group(input: GroupInput): Promise<ArtifactGroupView> {
    parseId('project', input.projectId)
    if (!(ARTIFACT_SLOTS as readonly string[]).includes(input.slot)) {
      throw libraryError('VALIDATION_FAILED', `候选组槽位非法：${String(input.slot)}`, { slot: input.slot })
    }
    const artifactIds: ArtifactId[] = []
    for (const artifactId of input.artifactIds ?? []) {
      const artifact = await this.requireGroupable(artifactId, input.projectId)
      if (!artifactIds.includes(artifact.artifactId)) artifactIds.push(artifact.artifactId)
    }
    const primary = input.primaryArtifactId
    if (primary !== undefined && !artifactIds.includes(primary)) {
      throw libraryError('VALIDATION_FAILED', `主选 ${primary} 不在候选组内`, { artifactId: primary })
    }
    const group: ArtifactGroup = {
      groupId: newArtifactGroupId(),
      projectId: input.projectId,
      slot: input.slot,
      artifactIds,
      ...(primary === undefined ? {} : { primaryArtifactId: primary }),
    }
    return this.store.commitGroup(group)
  }

  /** 向候选组追加候选；缺 provenance / 跨项目 / 组不存在一律拒绝。 */
  async addToGroup(groupId: ArtifactGroupId, artifactId: ArtifactId): Promise<ArtifactGroupView> {
    parseId('artifactGroup', groupId)
    return this.serialize(`group:${groupId}`, async () => {
      const current = await this.store.readGroup(groupId)
      if (current === undefined) throw libraryError('NOT_FOUND', `候选组不存在：${groupId}`)
      const artifact = await this.requireGroupable(artifactId, current.group.projectId)
      if (current.group.artifactIds.includes(artifact.artifactId)) return current
      const artifactIds = [...current.group.artifactIds, artifact.artifactId]
      // 显式规则：空组的第一个候选成为主选，之后的主选只能经 setPrimary 改变。
      const primaryArtifactId = current.group.primaryArtifactId ?? artifact.artifactId
      const group: ArtifactGroup = { ...current.group, artifactIds, primaryArtifactId }
      return this.store.commitGroup(group, current.revision)
    })
  }

  /**
   * 切换主选；`expectedRevision` 可选，提供时版本不符返回 CONFLICT。
   * 同一候选组的并发调用在进程内串行，版本号单调递增。
   */
  async setPrimary(
    groupId: ArtifactGroupId,
    artifactId: ArtifactId,
    options: { readonly expectedRevision?: number } = {},
  ): Promise<ArtifactGroupView> {
    parseId('artifactGroup', groupId)
    return this.serialize(`group:${groupId}`, async () => {
      const current = await this.store.readGroup(groupId)
      if (current === undefined) throw libraryError('NOT_FOUND', `候选组不存在：${groupId}`)
      if (!current.group.artifactIds.includes(artifactId)) {
        throw libraryError('VALIDATION_FAILED', `产物 ${artifactId} 不在候选组 ${groupId} 内`)
      }
      await this.requireGroupable(artifactId, current.group.projectId)
      if (options.expectedRevision !== undefined && options.expectedRevision !== current.revision) {
        throw libraryError('CONFLICT', `候选组 ${groupId} 已被并发修改（磁盘版本 ${String(current.revision)}）`, {
          groupId,
          expectedRevision: options.expectedRevision,
          revision: current.revision,
        })
      }
      const group: ArtifactGroup = { ...current.group, primaryArtifactId: artifactId }
      return this.store.commitGroup(group, current.revision)
    })
  }

  async readGroup(groupId: ArtifactGroupId): Promise<ArtifactGroupView | undefined> {
    return this.store.readGroup(groupId)
  }

  async listGroups(): Promise<ArtifactGroupView[]> {
    return this.store.listGroups()
  }

  /**
   * 删除候选组记录；仍有绑定时拒绝，必须先 `unbind`，避免留下悬空引用。
   */
  async removeGroup(groupId: ArtifactGroupId): Promise<boolean> {
    parseId('artifactGroup', groupId)
    return this.serialize(`group:${groupId}`, async () => {
      const bindings = await this.store.listBindings()
      const referencing = bindings.filter(view => view.binding.groupId === groupId)
      if (referencing.length > 0) {
        throw libraryError('CONFLICT', `候选组 ${groupId} 仍被绑定引用，请先解除绑定`, {
          bindings: referencing.map(view => view.key),
        })
      }
      return this.store.removeGroup(groupId)
    })
  }

  /* ── 绑定 ─────────────────────────────────────────────── */

  /**
   * 绑定一个引用键到候选组（默认取组的主选）。
   *
   * 主选产物必须存在且有完整 provenance；绑定只存 id，不存文件路径。
   */
  async bind(input: BindInput): Promise<Binding> {
    const key = normalizeBindingKey(input.key)
    parseId('artifactGroup', input.groupId)
    return this.serialize(`binding:${key}`, async () => {
      const current = await this.store.readGroup(input.groupId)
      if (current === undefined) throw libraryError('NOT_FOUND', `候选组不存在：${input.groupId}`)
      const primaryArtifactId = input.primaryArtifactId ?? current.group.primaryArtifactId
      if (primaryArtifactId === undefined) {
        throw libraryError('VALIDATION_FAILED', `候选组 ${input.groupId} 尚未选择主选，无法绑定`)
      }
      if (!current.group.artifactIds.includes(primaryArtifactId)) {
        throw libraryError('VALIDATION_FAILED', `主选 ${primaryArtifactId} 不在候选组 ${input.groupId} 内`)
      }
      await this.requireGroupable(primaryArtifactId, current.group.projectId)
      return this.store.commitBinding(key, { groupId: input.groupId, primaryArtifactId })
    })
  }

  /** 解除绑定；不存在时返回 false（幂等）。 */
  async unbind(key: string): Promise<boolean> {
    const normalized = normalizeBindingKey(key)
    return this.serialize(`binding:${normalized}`, () => this.store.removeBinding(normalized))
  }

  async readBinding(key: string): Promise<Binding | undefined> {
    return this.store.readBinding(normalizeBindingKey(key))
  }

  async listBindings(): Promise<BindingView[]> {
    return this.store.listBindings()
  }

  /* ── 清理 ─────────────────────────────────────────────── */

  /** 删除项目内的全部产物、候选组与绑定（删除项目时调用）。 */
  async purge(): Promise<{ artifacts: number; groups: number; bindings: number }> {
    return this.store.purge()
  }

  /** 读取并要求可加入候选组的产物：存在、同项目、provenance 完整。 */
  private async requireGroupable(artifactId: ArtifactId, projectId: ProjectId): Promise<Artifact> {
    const artifact = await this.store.readArtifact(artifactId)
    requireProvenance(artifact.provenance, `产物 ${artifactId} 的`)
    if (artifact.projectId !== projectId) {
      throw libraryError('VALIDATION_FAILED', `产物 ${artifactId} 属于其他项目，不能跨项目引用`)
    }
    return artifact
  }
}

function normalizeBindingKey(raw: string): string {
  const key = typeof raw === 'string' ? raw.trim() : ''
  if (key === '') throw libraryError('VALIDATION_FAILED', '绑定键不能为空')
  if (key.length > 200) throw libraryError('VALIDATION_FAILED', `绑定键过长（${String(key.length)} > 200）`)
  if (/[\u0000-\u001f\u007f]/.test(key)) throw libraryError('VALIDATION_FAILED', '绑定键含控制字符')
  return key
}
