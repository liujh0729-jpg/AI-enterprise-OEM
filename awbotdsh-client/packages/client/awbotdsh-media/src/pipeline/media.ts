import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { Artifact, ArtifactKind, ArtifactSlot, Channel, Cost, Provenance } from '../contract/artifact.js'
import { isId, newJobStepId, type JobId, type ProjectId } from '../contract/ids.js'
import type { JobStepKind } from '../contract/job.js'
import type { JobStepScope, StepRecord } from '../jobs/step-journal.js'
import { ArtifactLibrary } from '../library/artifact-library.js'
import { generateImageFile, generateVideoFile, resolveMediaModel, synthesizeSpeechFile } from '../media/aipdd.js'
import { enhanceVideoFile, probeVolc } from '../media/volc.js'
import { uploadTosFile, CLOUD_ASSET_SOURCE_HINT } from '../media/tos.js'
import { isPublicReferenceUrl, localReferenceFile, resolvePublicReferenceUrls } from '../media/reference-urls.js'
import {
  beatSpeechText,
  buildImagePrompt,
  buildVideoPrompt,
  imageSizeFor,
  portraitImagePrompt,
  sceneImagePrompt,
} from '../prompts.js'
import type { EpisodeState, ProjectState } from '../types.js'
import { episodeDir, projectDir, writeJson, writeText } from '../store.js'
import type { PipelineContext } from './content.js'
import { currentEncoder, h264Args } from './encoder.js'

export interface MediaOptions {
  episodes?: number[]
  force?: boolean
  /** 节点配置：覆盖本节点所有条目的提示词；空则沿用自动拼装。 */
  prompt?: string
  /** 节点配置：覆盖图片尺寸（如 1024x1024）；空则按项目画面比例推导。 */
  size?: string
  /** 节点配置：覆盖画面比例（如 16:9）；空则用项目风格里的比例。 */
  ratio?: string
  /** 节点配置：覆盖单段时长（秒）。 */
  durationSec?: number
  /** 节点配置：视频 / 合成分辨率（720p / 1080p）；视频必填，缺失即报错，不再默认为 720p。 */
  resolution?: string
  /**
   * 节点配置：合成/增强引擎；合成始终由本机 ffmpeg 完成，云端增强走 enhanceEpisodes。
   * 只认显式值：`auto` 不再被接受，缺失时按解析链报错而不是由插件代选。
   */
  engine?: 'auto' | 'volc' | 'local'
  /** 节点配置：生成后用火山 AI MediaKit 做超清增强。 */
  superResolution?: boolean
  /** 用户选择的超清默认模型；空表示未设默认，走标准增强。 */
  enhanceModel?: string
  /** 资产库生成的公开参考 URL（外链或本地签名链接）。 */
  references?: string[]
  /** 节点配置：本次生成使用的图片模型 id；空则用设置里的默认模型。 */
  imageModel?: string
  /** 节点配置：本次生成使用的视频模型 id；空则用设置里的默认模型。 */
  videoModel?: string
  /** 节点配置：本次配音使用的语音模型与声线；空则用设置里的默认值。 */
  ttsModel?: string
  voice?: string
}

interface MediaOutcome {
  done: number
  skipped: number
  failed: number
  files: string[]
}

function slug(raw: string, fallback: string): string {
  const text = (raw || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 40)
  return text || fallback
}

function relativeOf(pipe: PipelineContext, file: string): string {
  return relative(projectDir(pipe.workspaceDir, pipe.project.id), file).replace(/\\/g, '/')
}

/** 显式文本参数：去掉首尾空白；非字符串或空白一律视为“未设置”，交给解析链报错。 */
function explicitText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function absolute(pipe: PipelineContext, rel: string | undefined): string | null {
  if (!rel) return null
  const root = projectDir(pipe.workspaceDir, pipe.project.id)
  const file = join(root, rel)
  const within = relative(resolve(root), resolve(file))
  if (within === '' || within.startsWith('..') || isAbsolute(within)) throw new Error(`项目内路径越界：${rel}`)
  return file
}

async function exists(file: string | null): Promise<boolean> {
  if (!file) return false
  try {
    return (await stat(file)).isFile()
  } catch {
    return false
  }
}

async function mapLimit<T>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
  signal: AbortSignal,
): Promise<void> {
  let cursor = 0
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length || 1)) }, async () => {
    while (true) {
      if (signal.aborted) throw signal.reason ?? new Error('操作已取消')
      const index = cursor
      cursor += 1
      const item = items[index]
      if (item === undefined) return
      await worker(item, index)
    }
  })
  await Promise.all(runners)
}

function selectedEpisodes(project: ProjectState, episodes?: number[]): EpisodeState[] {
  if (!episodes || episodes.length === 0) return project.episodes
  return project.episodes.filter(episode => episodes.includes(episode.index))
}

function markMedia(pipe: PipelineContext, status: 'running' | 'done' | 'failed'): void {
  pipe.project.stages.media = status
}

/* ── Step 检查点（ARCHITECTURE §6） ─────────────────────── */

/** 管道上下文里的 Step 作用域：由任务入口注入；直接调用管道时不存在。 */
type PipeWithSteps = PipelineContext & { readonly steps?: JobStepScope }

function stepScopeOf(pipe: PipelineContext): JobStepScope | undefined {
  return (pipe as PipeWithSteps).steps
}

/**
 * 一个条目的 Step 链：调用 → 下载 → 提交 Artifact。
 *
 * `commit-artifact` 是检查点：已成功的条目在恢复时直接跳过（不再调用适配器，
 * 不重复扣费、不重复落产物）；失败按分类与尝试上限决定能否重试。
 */
interface ItemClaim {
  /** 已有结论：`succeeded` 跳过，`failed`/`cancelled` 保持结论。 */
  readonly skipped: boolean
  readonly record?: StepRecord
  /** 开始调用适配器（记录一次尝试）。 */
  invoking(): void
  /** 适配器已把文件下载到本地。 */
  downloaded(): void
  /** Artifact 提交成功：记 artifactId 与已知成本。 */
  commit(artifactId: string, cost?: Cost): void
  /** 记录失败；调用阶段失败时同时把提交 Step 标为失败（重试单元是整条条目）。 */
  fail(error: unknown): void
}

/** 打开一个条目的检查点；阶段名进键，避免不同阶段复用同一槽位时互相跳过。 */
function claimItem(pipe: PipelineContext, stage: string, slotKey: string): ItemClaim {
  const steps = stepScopeOf(pipe)
  const key = `${stage}:${slotKey}`
  if (steps === undefined) {
    return { skipped: false, invoking() {}, downloaded() {}, commit() {}, fail() {} }
  }
  const gate = steps.begin('commit-artifact', key)
  if (gate.skip) return { skipped: true, record: gate.record, invoking() {}, downloaded() {}, commit() {}, fail() {} }
  let phase: JobStepKind = 'invoke'
  return {
    skipped: false,
    invoking() {
      steps.begin('resolve-input', key)
      steps.succeed('resolve-input', key) // 输入解析在进入条目时已完成
      steps.begin('resolve-model', key)
      steps.succeed('resolve-model', key) // 模型在阶段开头已显式解析
      steps.begin('invoke', key)
    },
    downloaded() {
      steps.succeed('invoke', key)
      steps.begin('download', key)
      steps.succeed('download', key)
      phase = 'commit-artifact'
    },
    commit(artifactId: string, cost?: Cost) {
      steps.succeed('commit-artifact', key, { artifactIds: [artifactId], ...(cost === undefined ? {} : { cost }) })
    },
    fail(error: unknown) {
      steps.fail(phase, key, error)
      if (phase !== 'commit-artifact') steps.fail('commit-artifact', key, error)
    },
  }
}

/** 条目被检查点判定不可继续时的失败文案（用于逐项失败摘要）。 */
function claimBlockedLabel(record: StepRecord | undefined): string {
  if (record === undefined) return '已提交，跳过'
  if (record.status === 'cancelled') return '任务已取消，不再提交'
  return `上次失败不可重试或已达重试上限：${record.error?.message ?? '未知原因'}`
}

/* ── 产物提交（ArtifactStore / ArtifactLibrary） ───────────── */

/** 下载与 ffmpeg 的临时落点目录；每次生成各用一个子目录，结束后整体删除。 */
const INCOMING_DIR = '.artifact-incoming'

function hashText(text: string): string {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`
}

/** 稳定 JSON：键排序、丢弃 undefined，供参数哈希使用（同一输入永远同一哈希）。 */
function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`
}

/** provenance.provider：模型 id 形如 `provider|model` / `provider:model` 时取前缀，否则记为网关。 */
export function providerOf(model: string): string {
  const head = model.split(/[|:]/u)[0]?.trim() ?? ''
  return head === '' || head === model ? 'aipdd' : head
}

/**
 * 契约 project id：项目目录 id 由用户命名，合法时沿用，否则按目录 id 稳定派生。
 * 同一项目每次派生结果相同，重生成仍落在同一个产物库。
 */
export function contractProjectIdOf(projectId: string): ProjectId {
  if (isId('project', projectId)) return projectId
  return `prj_${createHash('sha256').update(projectId).digest('hex').slice(0, 24)}` as ProjectId
}

/**
 * 契约 job id：宿主任务 id 已是 `job_*` 时沿用，否则按宿主 id 稳定派生。
 * 会话任务 id（`drama-<uuid>`）不能直接当契约 id，派生后仍可反查同一个任务。
 */
export function contractJobIdOf(jobId: string): JobId {
  if (isId('job', jobId)) return jobId
  return `job_${createHash('sha256').update(jobId).digest('hex').slice(0, 24)}` as JobId
}

/** 执行 controls 透传的任务身份；缺失时拒绝提交，并给出可操作入口。 */
function jobIdOf(pipe: PipelineContext): JobId {
  const raw = (pipe as PipelineContext & { readonly jobId?: unknown }).jobId
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (text === '') {
    throw new Error(
      '缺少 jobId，不能提交生成产物：请从任务入口发起生成（面板生成按钮、drama_media / drama_run，'
      + '或 POST /generation-runs），任务身份会随执行传入；直接调用生成函数没有可追溯的任务身份。',
    )
  }
  return contractJobIdOf(text)
}

export interface MediaArtifactRequest {
  /** 逻辑槽位绑定键（角色/场景/Beat/集），重生成沿用同一个键。 */
  readonly key: string
  /** 候选组槽位；槽位枚举闭合（contract/artifact.ts）。 */
  readonly slot: ArtifactSlot
  readonly kind: ArtifactKind
  /** 本机待提交文件；提交成功或失败后由 `close()` 清理所在临时目录。 */
  readonly sourceFile: string
  readonly provider: string
  readonly model: string
  readonly channel: Channel
  readonly prompt: string
  readonly params: Readonly<Record<string, unknown>>
  /** 派生产物（增强/缩略）：追加版本但不切换主选。 */
  readonly keepPrimary?: boolean
  /**
   * 适配器声明的本条成本；宿主/适配器没有价格时省略（绝不编造金额）。
   * 有值时写进 Artifact 的 `cost`，否则 Job 成本汇总记 `unknown`。
   */
  readonly cost?: Cost
}

export interface MediaArtifact {
  readonly artifact: Artifact
  /** 项目内相对路径（`artifacts/files/...`）；旧字段（beat.frameFile 等）写到这个值。 */
  readonly file: string
}

/**
 * 媒体产物写入器：把本机临时文件提交为不可变 Artifact，并为逻辑槽位维护候选组与主选。
 *
 * 规则（docs/ARCHITECTURE.md §4.3、§6）：
 * - 首次产物新建候选组，并显式设为主选后绑定；
 * - 重生成追加版本（新 artifactId 与新文件），旧文件保留，显式切主选；
 * - 取消后不再提交；探测/记录失败不留下半条记录（由存储层保证）；
 * - 临时文件每次生成一个独立目录，结束后删除。
 */
export class MediaArtifactWriter {
  private constructor(
    private readonly pipe: PipelineContext,
    private readonly library: ArtifactLibrary,
    private readonly projectId: ProjectId,
    private readonly jobId: JobId,
    private readonly runDir: string,
  ) {}

  static async open(pipe: PipelineContext): Promise<MediaArtifactWriter> {
    const jobId = jobIdOf(pipe)
    const dir = projectDir(pipe.workspaceDir, pipe.project.id)
    const library = await ArtifactLibrary.open({ projectDir: dir })
    const runDir = join(dir, INCOMING_DIR, randomUUID())
    await mkdir(runDir, { recursive: true })
    return new MediaArtifactWriter(pipe, library, contractProjectIdOf(pipe.project.id), jobId, runDir)
  }

  /** 本次生成专用的临时文件基名（不带扩展名）；文件名唯一，绝不覆盖已有文件。 */
  incomingPath(label: string): string {
    return join(this.runDir, `${slug(label, 'media')}-${randomUUID()}`)
  }

  /** 本次生成专用的临时子目录（ffmpeg 中间件）。 */
  async scratchDir(label: string): Promise<string> {
    const dir = join(this.runDir, slug(label, 'scratch'))
    await mkdir(dir, { recursive: true })
    return dir
  }

  /** 删除本次生成的临时目录；产物已落在 artifacts/，临时文件不再需要。 */
  async close(): Promise<void> {
    await rm(this.runDir, { recursive: true, force: true }).catch(() => undefined)
  }

  async publish(request: MediaArtifactRequest): Promise<MediaArtifact> {
    this.pipe.signal.throwIfAborted()
    const bytes = new Uint8Array(await readFile(request.sourceFile))
    this.pipe.signal.throwIfAborted()
    const provenance: Provenance = {
      provider: request.provider,
      model: request.model,
      channel: request.channel,
      paramsHash: hashText(stableJson(request.params)),
      promptHash: hashText(request.prompt),
      jobId: this.jobId,
      stepId: newJobStepId(),
    }
    const binding = await this.library.readBinding(request.key)
    const supersedes = binding === undefined
      ? undefined
      : binding.primaryArtifactId ?? (await this.library.readGroup(binding.groupId))?.group.primaryArtifactId
    if (binding !== undefined && supersedes !== undefined) {
      this.pipe.signal.throwIfAborted()
      const artifact = await this.library.commitVersion({
        supersedes,
        provenance,
        bytes,
        kind: request.kind,
        // 首次提交时先在无组状态下完成校验，再单独建组；因此这里必须显式指定共享的候选组。
        groupId: binding.groupId,
        ...(request.keepPrimary === true ? { derivedFrom: supersedes } : {}),
        ...(request.cost === undefined ? {} : { cost: request.cost }),
      })
      if (request.keepPrimary !== true) {
        await this.library.setPrimary(binding.groupId, artifact.artifactId)
        await this.library.bind({
          key: request.key,
          groupId: binding.groupId,
          primaryArtifactId: artifact.artifactId,
        })
      }
      return { artifact, file: projectRelativeArtifactFile(artifact.file) }
    }
    this.pipe.signal.throwIfAborted()
    const artifact = await this.library.createArtifact({
      projectId: this.projectId,
      kind: request.kind,
      provenance,
      bytes,
      ...(request.cost === undefined ? {} : { cost: request.cost }),
    })
    if (request.keepPrimary !== true) {
      const view = await this.library.group({
        projectId: this.projectId,
        slot: request.slot,
        artifactIds: [artifact.artifactId],
        primaryArtifactId: artifact.artifactId,
      })
      await this.library.bind({
        key: request.key,
        groupId: view.group.groupId,
        primaryArtifactId: artifact.artifactId,
      })
    }
    return { artifact, file: projectRelativeArtifactFile(artifact.file) }
  }
}

/**
 * Artifact 的 `file` 相对产物根（`files/<artifactId>-v<n>.<ext>`），
 * 旧字段与 `/drama-media` 预览需要的是相对项目目录的路径。
 */
function projectRelativeArtifactFile(file: string): string {
  return `artifacts/${file.replace(/\\/g, '/')}`
}

/** 槽位键：同一逻辑槽位重生成沿用同一个键，因此追加版本而不是新建候选组。 */
function beatSlotKey(episode: EpisodeState, beatIndex: number, slot: string): string {
  const beat = episode.beats[beatIndex]
  const identity = beat?.beatId && beat.beatId.trim() !== '' ? beat.beatId : `ep${episode.index}-beat${beatIndex + 1}`
  return `episode:${episode.index}:beat:${identity}:${slot}`
}

/** 把 Artifact 元数据写回项目的像素字段；视频尺寸仍由 ffprobe 回读补齐。 */
function applyImageSize(
  artifact: Artifact,
  set: (width: number, height: number) => void,
): void {
  if (artifact.width === undefined || artifact.height === undefined) return
  set(artifact.width, artifact.height)
}

export async function generatePortraits(pipe: PipelineContext, options: MediaOptions = {}): Promise<MediaOutcome> {
  const { project, settings } = pipe
  if (project.characters.length === 0) throw new Error('还没有人物卡：先规划人物卡再生成定妆照')
  // 先确认任务身份与产物库可用，避免调用模型后才因缺 provenance 无法提交。
  const model = resolveMediaModel(pipe.ctx, 'image', options.imageModel || settings.imageModel, pipe.signal)
  const size = options.size || imageSizeFor(options.ratio || project.style.aspectRatio)
  const ratio = options.ratio || project.style.aspectRatio
  const writer = await MediaArtifactWriter.open(pipe)
  markMedia(pipe, 'running')
  await pipe.save()
  const outcome: MediaOutcome = { done: 0, skipped: 0, failed: 0, files: [] }
  const failures: string[] = []
  pipe.progress(0, project.characters.length, '生成人物定妆照')
  let index = 0
  try {
    for (const character of project.characters) {
      index += 1
      pipe.signal.throwIfAborted()
      const slotKey = `character:${character.name}:portrait`
      const claim = claimItem(pipe, 'portraits', slotKey)
      if (claim.skipped) {
        if (claim.record === undefined || claim.record.status === 'succeeded') outcome.skipped += 1
        else {
          outcome.failed += 1
          failures.push(`${character.name}：${claimBlockedLabel(claim.record)}`)
        }
        pipe.progress(index, project.characters.length, `跳过 ${character.name}`)
        continue
      }
      if (!options.force && await exists(absolute(pipe, character.portraitFile))) {
        outcome.skipped += 1
        pipe.progress(index, project.characters.length, `跳过 ${character.name}`)
        continue
      }
      try {
        const prompt = options.prompt || character.portraitPrompt || portraitImagePrompt(project, character, options.ratio)
        const references = await materializeReferenceUrls(pipe, options.references)
        claim.invoking()
        const file = await generateImageFile(pipe.ctx, {
          prompt,
          model,
          size,
          ...(references.length ? { referencePaths: references } : {}),
          destWithoutExt: writer.incomingPath(`${character.name}-portrait`),
          signal: pipe.signal,
        })
        claim.downloaded()
        const published = await writer.publish({
          key: slotKey,
          slot: 'thumbnail',
          kind: 'image',
          sourceFile: file,
          provider: providerOf(model),
          model,
          channel: 'host',
          prompt,
          params: { model, size, ratio, references: references.length },
        })
        claim.commit(published.artifact.artifactId, published.artifact.cost)
        character.portraitFile = published.file
        applyImageSize(published.artifact, (width, height) => { character.width = width; character.height = height })
        outcome.done += 1
        outcome.files.push(published.file)
        await pipe.save()
      } catch (error) {
        if (!pipe.signal.aborted) claim.fail(error)
        outcome.failed += 1
        failures.push(`${character.name}：${error instanceof Error ? error.message : String(error)}`)
      }
      pipe.progress(index, project.characters.length, `定妆照 ${index}/${project.characters.length}`)
    }
  } finally {
    await writer.close()
  }
  markMedia(pipe, failures.length > 0 ? 'failed' : 'done')
  await pipe.save()
  if (failures.length > 0) throw new Error(`人物定妆照有 ${failures.length} 项失败：${failures.slice(0, 3).join('；')}`)
  return outcome
}

export async function generateSceneImages(pipe: PipelineContext, options: MediaOptions = {}): Promise<MediaOutcome> {
  const { project, settings } = pipe
  if (project.scenes.length === 0) throw new Error('还没有场景：先规划场景再生成场景图')
  const model = resolveMediaModel(pipe.ctx, 'image', options.imageModel || settings.imageModel, pipe.signal)
  const size = options.size || imageSizeFor(options.ratio || project.style.aspectRatio)
  const ratio = options.ratio || project.style.aspectRatio
  const writer = await MediaArtifactWriter.open(pipe)
  markMedia(pipe, 'running')
  await pipe.save()
  const outcome: MediaOutcome = { done: 0, skipped: 0, failed: 0, files: [] }
  const failures: string[] = []
  pipe.progress(0, project.scenes.length, '生成场景图')
  let index = 0
  try {
    for (const scene of project.scenes) {
      index += 1
      pipe.signal.throwIfAborted()
      const slotKey = `scene:${scene.name}:image`
      const claim = claimItem(pipe, 'scenes', slotKey)
      if (claim.skipped) {
        if (claim.record === undefined || claim.record.status === 'succeeded') outcome.skipped += 1
        else {
          outcome.failed += 1
          failures.push(`${scene.name}：${claimBlockedLabel(claim.record)}`)
        }
        pipe.progress(index, project.scenes.length, `跳过 ${scene.name}`)
        continue
      }
      if (!options.force && await exists(absolute(pipe, scene.imageFile))) {
        outcome.skipped += 1
        pipe.progress(index, project.scenes.length, `跳过 ${scene.name}`)
        continue
      }
      try {
        const prompt = options.prompt || scene.imagePrompt || sceneImagePrompt(project, scene, options.ratio)
        const references = await materializeReferenceUrls(pipe, options.references)
        claim.invoking()
        const file = await generateImageFile(pipe.ctx, {
          prompt,
          model,
          size,
          ...(references.length ? { referencePaths: references } : {}),
          destWithoutExt: writer.incomingPath(`${scene.name}-scene`),
          signal: pipe.signal,
        })
        claim.downloaded()
        const published = await writer.publish({
          key: slotKey,
          slot: 'thumbnail',
          kind: 'image',
          sourceFile: file,
          provider: providerOf(model),
          model,
          channel: 'host',
          prompt,
          params: { model, size, ratio, references: references.length },
        })
        claim.commit(published.artifact.artifactId, published.artifact.cost)
        scene.imageFile = published.file
        applyImageSize(published.artifact, (width, height) => { scene.width = width; scene.height = height })
        outcome.done += 1
        outcome.files.push(published.file)
        await pipe.save()
      } catch (error) {
        if (!pipe.signal.aborted) claim.fail(error)
        outcome.failed += 1
        failures.push(`${scene.name}：${error instanceof Error ? error.message : String(error)}`)
      }
      pipe.progress(index, project.scenes.length, `场景图 ${index}/${project.scenes.length}`)
    }
  } finally {
    await writer.close()
  }
  markMedia(pipe, failures.length > 0 ? 'failed' : 'done')
  await pipe.save()
  if (failures.length > 0) throw new Error(`场景图有 ${failures.length} 项失败：${failures.slice(0, 3).join('；')}`)
  return outcome
}


const REFERENCE_MAX_BYTES = 20 * 1024 * 1024

/**
 * 把资产库给的参考地址物化为本地文件，供需要 multipart 的图片接口使用。
 *
 * 公网地址先下载字节；本机地址（`/drama-media/...`、`/drama-asset/...` 或项目内相对路径）
 * 直接读取本机文件，不要求配置公网地址或上传。
 */
async function materializeReferenceUrls(pipe: PipelineContext, urls: string[] | undefined): Promise<string[]> {
  const list = (urls || []).filter(url => typeof url === 'string' && url.trim() !== '').slice(0, 4)
  const out: string[] = []
  for (const url of list) {
    try {
      if (!isPublicReferenceUrl(url)) {
        const local = await localReferenceFile(pipe.workspaceDir, url, pipe.project.id)
        if (!local) throw new Error('本机参考素材不存在')
        const info = await stat(local.filePath)
        if (info.size > REFERENCE_MAX_BYTES) throw new Error('参考文件超过 20MB')
        out.push(local.filePath)
        continue
      }
      const response = await fetch(url, { signal: AbortSignal.timeout(60_000) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const bytes = Buffer.from(await response.arrayBuffer())
      if (bytes.byteLength > REFERENCE_MAX_BYTES) throw new Error('参考文件超过 20MB')
      const type = response.headers.get('content-type') || ''
      const ext = type.includes('png') ? '.png' : type.includes('jpeg') ? '.jpg' : type.includes('webp') ? '.webp' : type.includes('mp4') ? '.mp4' : '.bin'
      const dir = join(projectDir(pipe.workspaceDir, pipe.project.id), '.media-refs')
      await mkdir(dir, { recursive: true })
      const file = join(dir, `${createHash('sha256').update(url).digest('hex').slice(0, 24)}${ext}`)
      await writeFile(file, bytes)
      out.push(file)
    } catch (error) {
      pipe.log(`参考素材拉取失败（${url.slice(0, 80)}）：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return out
}

function frameReferences(pipe: PipelineContext, episode: EpisodeState, beatIndex: number): string[] {
  const beat = episode.beats[beatIndex]
  if (beat === undefined) return []
  const refs: string[] = []
  const scene = pipe.project.scenes.find(item => item.name === beat.scene)
  const sceneFile = absolute(pipe, scene?.imageFile)
  if (sceneFile) refs.push(sceneFile)
  for (const name of beat.characters.slice(0, 3)) {
    const character = pipe.project.characters.find(item => item.name === name || item.aliases.includes(name))
    const file = absolute(pipe, character?.portraitFile)
    if (file) refs.push(file)
  }
  return refs.slice(0, 4)
}

export async function generateFrames(pipe: PipelineContext, options: MediaOptions = {}): Promise<MediaOutcome> {
  const { project, settings } = pipe
  const episodes = selectedEpisodes(project, options.episodes)
  const total = episodes.reduce((sum, episode) => sum + episode.beats.length, 0)
  if (total === 0) throw new Error('还没有分镜，无法生成首帧')
  const model = resolveMediaModel(pipe.ctx, 'image', options.imageModel || settings.imageModel, pipe.signal)
  const size = options.size || imageSizeFor(options.ratio || project.style.aspectRatio)
  const ratio = options.ratio || project.style.aspectRatio
  const writer = await MediaArtifactWriter.open(pipe)
  markMedia(pipe, 'running')
  await pipe.save()
  const outcome: MediaOutcome = { done: 0, skipped: 0, failed: 0, files: [] }
  const failures: string[] = []
  let done = 0
  pipe.progress(0, total, '生成首帧')
  try {
    for (const episode of episodes) {
      for (let index = 0; index < episode.beats.length; index += 1) {
        const beat = episode.beats[index]
        if (beat === undefined) continue
        pipe.signal.throwIfAborted()
        done += 1
        const slotKey = beatSlotKey(episode, index, 'firstFrame')
        const claim = claimItem(pipe, 'frames', slotKey)
        if (claim.skipped) {
          if (claim.record === undefined || claim.record.status === 'succeeded') outcome.skipped += 1
          else {
            outcome.failed += 1
            failures.push(`E${episode.index} Beat ${beat.index}：${claimBlockedLabel(claim.record)}`)
          }
          pipe.progress(done, total, `跳过第 ${episode.index} 集 Beat ${beat.index}`)
          continue
        }
        if (!options.force && await exists(absolute(pipe, beat.frameFile))) {
          outcome.skipped += 1
          pipe.progress(done, total, `跳过第 ${episode.index} 集 Beat ${beat.index}`)
          continue
        }
        try {
          const scene = project.scenes.find(item => item.name === beat.scene)
          const prompt = options.prompt || beat.imagePrompt || buildImagePrompt(project, beat, scene, project.characters)
          const references = await materializeReferenceUrls(pipe, options.references)
          const frameRefs = [...frameReferences(pipe, episode, index), ...references].slice(0, 4)
          claim.invoking()
          const file = await generateImageFile(pipe.ctx, {
            prompt,
            model,
            size,
            referencePaths: frameRefs,
            destWithoutExt: writer.incomingPath(`beat-${beat.index}-frame`),
            signal: pipe.signal,
          })
          claim.downloaded()
          const published = await writer.publish({
            key: slotKey,
            slot: 'firstFrame',
            kind: 'image',
            sourceFile: file,
            provider: providerOf(model),
            model,
            channel: 'host',
            prompt,
            params: { model, size, ratio, references: frameRefs.length },
          })
          claim.commit(published.artifact.artifactId, published.artifact.cost)
          beat.frameFile = published.file
          applyImageSize(published.artifact, (width, height) => {
            beat.frameWidth = width
            beat.frameHeight = height
          })
          outcome.done += 1
          outcome.files.push(published.file)
          await pipe.save()
        } catch (error) {
          if (!pipe.signal.aborted) claim.fail(error)
          outcome.failed += 1
          failures.push(`E${episode.index} Beat ${beat.index}：${error instanceof Error ? error.message : String(error)}`)
        }
        pipe.progress(done, total, `首帧 ${done}/${total}`)
      }
      episode.stages.media = failures.length > 0 ? 'failed' : 'running'
      await pipe.save()
    }
  } finally {
    await writer.close()
  }
  markMedia(pipe, failures.length > 0 ? 'failed' : 'done')
  await pipe.save()
  if (failures.length > 0) throw new Error(`首帧有 ${failures.length} 项失败：${failures.slice(0, 3).join('；')}`)
  return outcome
}

/**
 * 视频分辨率：显式参数（节点配置 / 请求）→ 明确报错。
 *
 * 设置里没有视频分辨率默认项，抽取与模型无关的档位选择，因此缺失时直接报错，
 * 不代选 720p：不同供应商对同一档位的实现不同，静默选择会把选择成本转嫁给结果。
 * @param options - 节点 / 调用显式参数。
 * @returns 可直接提交给视频接口的档位。
 */
export function resolveVideoResolution(options: { resolution?: string } = {}): '720p' | '1080p' {
  const value = explicitText(options.resolution)
  if (value === '720p' || value === '1080p') return value
  if (value === '') {
    throw new Error('未设置视频分辨率：请在画布「分镜 / 视频」节点选择 720p 或 1080p，或调用时显式传 resolution')
  }
  throw new Error(`视频分辨率只支持 720p / 1080p，收到「${value}」：请在节点配置里改选`)
}

export async function generateVideos(pipe: PipelineContext, options: MediaOptions = {}): Promise<MediaOutcome> {
  const { project, settings } = pipe
  const episodes = selectedEpisodes(project, options.episodes)
  const items = episodes.flatMap(episode => episode.beats.map(beat => ({ episode, beat })))
  if (items.length === 0) throw new Error('还没有分镜，无法生成视频')
  const model = resolveMediaModel(pipe.ctx, 'video', options.videoModel || settings.videoModel, pipe.signal)
  const resolution = resolveVideoResolution(options)
  if (options.superResolution) {
    const volc = await probeVolc(pipe.ctx)
    if (!volc.available) throw new Error(`超清增强需要火山 AI MediaKit：${volc.detail}`)
  }
  // 视频接口按 URL 拉取参考素材：已有公网地址直接使用，本地素材自动上传换取公网地址。
  // 所有分镜共享同一份解析结果，避免重复上传。
  const referenceUrls = await resolvePublicReferenceUrls(
    pipe.ctx,
    settings,
    pipe.workspaceDir,
    options.references?.slice(0, 8),
    project.id,
  )
  const writer = await MediaArtifactWriter.open(pipe)
  markMedia(pipe, 'running')
  await pipe.save()
  const outcome: MediaOutcome = { done: 0, skipped: 0, failed: 0, files: [] }
  const failures: string[] = []
  let done = 0
  pipe.progress(0, items.length, '生成视频片段')
  try {
    await mapLimit(items, Math.max(1, Math.min(settings.mediaConcurrency, 2)), async (item) => {
      pipe.signal.throwIfAborted()
      const { episode, beat } = item
      done += 1
      const beatIndex = episode.beats.indexOf(beat)
      const slotKey = beatSlotKey(episode, Math.max(0, beatIndex), 'video')
      const claim = claimItem(pipe, 'videos', slotKey)
      if (claim.skipped) {
        if (claim.record === undefined || claim.record.status === 'succeeded') outcome.skipped += 1
        else {
          outcome.failed += 1
          failures.push(`E${episode.index} Beat ${beat.index}：${claimBlockedLabel(claim.record)}`)
        }
        pipe.progress(done, items.length, `跳过 E${episode.index} Beat ${beat.index}`)
        return
      }
      if (!options.force && await exists(absolute(pipe, beat.videoFile))) {
        outcome.skipped += 1
        pipe.progress(done, items.length, `跳过 E${episode.index} Beat ${beat.index}`)
        return
      }
      try {
        const firstFrame = absolute(pipe, beat.frameFile)
        let firstFrameUrl = ''
        if (firstFrame) {
          // 数字资产管理是资产主通道：优先且默认走平台数字资产接口。
          const assets = pipe.ctx.get('awbotdshPlatformAssets') as { upload(input: { path: string; filename?: string }): Promise<{ url: string }> } | undefined
          if (assets !== undefined) {
            try {
              firstFrameUrl = (await assets.upload({
                path: firstFrame,
                filename: beat.frameFile?.split('/').pop() || `beat_${beat.index}.png`,
              })).url
              pipe.log('首帧已上传平台数字资产')
            } catch (error) {
              pipe.log(`平台数字资产上传失败：${error instanceof Error ? error.message : String(error)}`)
            }
          }
          // TOS 只在用户在数字资产管理里显式选择它作为对象存储来源时使用（兼容已存配置）。
          if (!firstFrameUrl && settings.assetChannel === 'tos') {
            try {
              const uploaded = await uploadTosFile(pipe.ctx, settings, {
                filePath: firstFrame,
                projectId: project.id,
                relative: beat.frameFile || `ep${episode.index}/frames/beat_${beat.index}.png`,
              })
              firstFrameUrl = uploaded.publicUrl || uploaded.url
              pipe.log(`TOS 首帧已上传：${uploaded.key}`)
            } catch (error) {
              pipe.log(`TOS 首帧上传失败，回退 data URL：${error instanceof Error ? error.message : String(error)}`)
            }
          }
          if (!firstFrameUrl && assets === undefined && settings.assetChannel !== 'tos') {
            pipe.log(`首帧没有可用的云端资产来源，改用内联数据：${CLOUD_ASSET_SOURCE_HINT}`)
          }
        }
        const prompt = options.prompt || buildVideoPrompt(project, beat)
        const durationSec = options.durationSec || beat.durationSec
        const ratio = options.ratio || project.style.aspectRatio
        claim.invoking()
        const file = await generateVideoFile(pipe.ctx, {
          prompt,
          model,
          ...(firstFrame ? { firstFramePath: firstFrame } : {}),
          ...(firstFrameUrl ? { firstFrameUrl } : {}),
          durationSec,
          ratio,
          resolution,
          ...(referenceUrls.length ? { referenceUrls } : {}),
          destWithoutExt: writer.incomingPath(`beat-${beat.index}-video`),
          signal: pipe.signal,
        })
        claim.downloaded()
        let published = await writer.publish({
          key: slotKey,
          slot: 'video',
          kind: 'video',
          sourceFile: file,
          provider: providerOf(model),
          model,
          channel: 'host',
          prompt,
          params: { model, durationSec, ratio, resolution, references: referenceUrls.length, firstFrame: Boolean(firstFrame) },
        })
        if (options.superResolution) {
          pipe.progress(done, items.length, `超清增强 E${episode.index} Beat ${beat.index}`)
          const enhancedModel = options.enhanceModel || settings.enhanceModel
          try {
            const enhanced = await enhanceVideoFile(pipe.ctx, {
              inputPath: join(projectDir(pipe.workspaceDir, project.id), published.file),
              destWithoutExt: writer.incomingPath(`beat-${beat.index}-video-hd`),
              signal: pipe.signal,
              resolution: '1080p',
              ...(enhancedModel ? { model: enhancedModel } : {}),
            })
            // 增强片段是被接受的新版本：追加版本并切主选，原始片段文件保留。
            published = await writer.publish({
              key: slotKey,
              slot: 'video',
              kind: 'video',
              sourceFile: enhanced,
              provider: 'volc',
              model: enhancedModel || 'mediakit-enhance',
              channel: 'host',
              prompt,
              params: { model, durationSec, ratio, resolution: '1080p', superResolution: true },
            })
          } catch (error) {
            pipe.log(`超清增强失败，保留原始片段：${error instanceof Error ? error.message : String(error)}`)
          }
        }
        claim.commit(published.artifact.artifactId, published.artifact.cost)
        beat.videoFile = published.file
        // 视频尺寸不能从字节探测得出；清掉旧值，交给 ffprobe 回读新片段。
        delete beat.videoWidth
        delete beat.videoHeight
        outcome.done += 1
        outcome.files.push(published.file)
        await pipe.save()
      } catch (error) {
        if (!pipe.signal.aborted) claim.fail(error)
        outcome.failed += 1
        failures.push(`E${episode.index} Beat ${beat.index}：${error instanceof Error ? error.message : String(error)}`)
      }
      pipe.progress(done, items.length, `视频 ${done}/${items.length}`)
    }, pipe.signal)
  } finally {
    await writer.close()
  }
  markMedia(pipe, failures.length > 0 ? 'failed' : 'done')
  await pipe.save()
  if (failures.length > 0) throw new Error(`视频有 ${failures.length} 项失败：${failures.slice(0, 3).join('；')}`)
  return outcome
}

function srtTimestamp(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  const hh = String(Math.floor(total / 3600)).padStart(2, '0')
  const mm = String(Math.floor((total % 3600) / 60)).padStart(2, '0')
  const ss = String(total % 60).padStart(2, '0')
  return `${hh}:${mm}:${ss},000`
}

function buildSrt(episode: EpisodeState): string {
  let cursor = 0
  let sequence = 0
  const blocks: string[] = []
  for (const beat of episode.beats) {
    const start = cursor
    cursor += beat.durationSec
    const text = beatSpeechText(beat).replace(/\n/g, ' ').trim()
    if (!text) continue
    sequence += 1
    blocks.push(`${sequence}\n${srtTimestamp(start)} --> ${srtTimestamp(cursor)}\n${text}\n`)
  }
  return blocks.join('\n')
}

/**
 * 配音声线：显式参数 → 创作设置 → 明确报错。
 *
 * 管道里不内置任何供应商音色名，避免把某个供应商的默认音色当成全局默认；
 * 设置里的 `ttsVoice` 已有自己的默认值时仍按设置走（合法解析链），这里只补最后一环报错。
 * @param options - 节点 / 调用显式参数。
 * @param settings - 创作设置。
 * @returns 可直接提交给语音接口的声线 id。
 */
export function resolveVoice(
  options: { voice?: string } = {},
  settings: { ttsVoice?: string } = {},
): string {
  const voice = explicitText(options.voice) || explicitText(settings.ttsVoice)
  if (voice === '') {
    throw new Error('未设置配音声线：请在「设置 → 创作 → 配音声线」填写，或在节点配置 / 调用参数里显式传 voice')
  }
  return voice
}

export async function generateAudio(pipe: PipelineContext, options: MediaOptions = {}): Promise<MediaOutcome> {
  const { project, settings } = pipe
  const episodes = selectedEpisodes(project, options.episodes)
  const items = episodes.flatMap(episode => episode.beats.filter(beat => beatSpeechText(beat)).map(beat => ({ episode, beat })))
  if (items.length === 0) throw new Error('还没有台词或旁白，无法生成配音')
  const model = resolveMediaModel(pipe.ctx, 'audio', options.ttsModel || settings.ttsModel, pipe.signal)
  const voice = resolveVoice(options, settings)
  const writer = await MediaArtifactWriter.open(pipe)
  markMedia(pipe, 'running')
  await pipe.save()
  const outcome: MediaOutcome = { done: 0, skipped: 0, failed: 0, files: [] }
  const failures: string[] = []
  let done = 0
  pipe.progress(0, items.length, '生成配音')
  try {
    await mapLimit(items, settings.mediaConcurrency, async (item) => {
      pipe.signal.throwIfAborted()
      const { episode, beat } = item
      done += 1
      const slotKey = beatSlotKey(episode, Math.max(0, episode.beats.indexOf(beat)), 'audio')
      const claim = claimItem(pipe, 'audio', slotKey)
      if (claim.skipped) {
        if (claim.record === undefined || claim.record.status === 'succeeded') outcome.skipped += 1
        else {
          outcome.failed += 1
          failures.push(`E${episode.index} Beat ${beat.index}：${claimBlockedLabel(claim.record)}`)
        }
        pipe.progress(done, items.length, `跳过 E${episode.index} Beat ${beat.index}`)
        return
      }
      if (!options.force && await exists(absolute(pipe, beat.audioFile))) {
        outcome.skipped += 1
        pipe.progress(done, items.length, `跳过 E${episode.index} Beat ${beat.index}`)
        return
      }
      try {
        const input = beatSpeechText(beat)
        claim.invoking()
        const file = await synthesizeSpeechFile(pipe.ctx, {
          input,
          model,
          voice,
          format: 'mp3',
          destWithoutExt: writer.incomingPath(`beat-${beat.index}-audio`),
          signal: pipe.signal,
        })
        claim.downloaded()
        const published = await writer.publish({
          key: slotKey,
          slot: 'audio',
          kind: 'audio',
          sourceFile: file,
          provider: providerOf(model),
          model,
          channel: 'host',
          prompt: input,
          params: { model, voice, format: 'mp3' },
        })
        claim.commit(published.artifact.artifactId, published.artifact.cost)
        beat.audioFile = published.file
        outcome.done += 1
        outcome.files.push(published.file)
        await pipe.save()
      } catch (error) {
        if (!pipe.signal.aborted) claim.fail(error)
        outcome.failed += 1
        failures.push(`E${episode.index} Beat ${beat.index}：${error instanceof Error ? error.message : String(error)}`)
      }
      pipe.progress(done, items.length, `配音 ${done}/${items.length}`)
    }, pipe.signal)
  } finally {
    await writer.close()
  }
  for (const episode of episodes) {
    const srt = buildSrt(episode)
    if (srt) {
      const rel = `ep${String(episode.index).padStart(3, '0')}/subtitles.srt`
      await writeText(join(projectDir(pipe.workspaceDir, project.id), rel), srt)
      episode.srtFile = rel
    }
    episode.stages.media = failures.length > 0 ? 'failed' : 'done'
  }
  markMedia(pipe, failures.length > 0 ? 'failed' : 'done')
  await pipe.save()
  if (failures.length > 0) throw new Error(`配音有 ${failures.length} 项失败：${failures.slice(0, 3).join('；')}`)
  return outcome
}

function runProcess(
  command: string,
  args: string[],
  signal: AbortSignal,
  timeoutMs: number,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    let stdout = ''
    const timer = setTimeout(() => { child.kill(); reject(new Error(`${command} 超时`)) }, timeoutMs)
    const abort = () => { child.kill(); reject(new Error('操作已取消')) }
    signal.addEventListener('abort', abort, { once: true })
    child.stdout.on('data', (chunk: Buffer) => { stdout = (stdout + chunk.toString()).slice(-4000) })
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-4000) })
    child.on('error', (error) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      resolve({ code: code ?? 1, stdout, stderr })
    })
  })
}

async function hasFfmpeg(signal: AbortSignal): Promise<boolean> {
  try {
    const result = await runProcess('ffmpeg', ['-version'], signal, 10_000)
    return result.code === 0
  } catch {
    return false
  }
}

/** 合成 / 增强引擎：合成只有本机 ffmpeg 时间线，增强有火山 MediaKit 与本机 ffmpeg 两条通道。 */
export type MediaEngine = 'volc' | 'local'

/**
 * 合成 / 增强引擎：显式参数 → 设置 → 明确报错。
 *
 * `auto`（由插件按 Key 有无代选引擎）属于隐式兜底，不再接受；调用方必须明确选择通道。
 * @param options - 节点 / 调用显式参数。
 * @returns 明确的引擎通道。
 */
export function resolveEngine(options: { engine?: string } = {}): MediaEngine {
  const value = explicitText(options.engine)
  if (value === '') {
    throw new Error('未指定引擎：请显式传 engine=volc（火山 AI MediaKit 超分）或 engine=local（本机 ffmpeg）')
  }
  if (value === 'auto') {
    throw new Error('engine=auto 已移除：请显式选择 engine=volc（火山 AI MediaKit 超分）或 engine=local（本机 ffmpeg）')
  }
  if (value === 'volc' || value === 'local') return value
  throw new Error(`引擎只支持 volc / local，收到「${value}」`)
}

/** The engine and resolution one compose run actually uses. */
export interface ComposeProfile {
  /** 实际使用的引擎：合成本身恒由本机 ffmpeg 时间线完成。 */
  readonly engine: 'local'
  /** 调用方显式请求的引擎；没有显式请求时为 null（不再回落 `auto`）。 */
  readonly requestedEngine: MediaEngine | null
  /** Target resolution, or an empty string when segments keep their own size. */
  readonly resolution: '720p' | '1080p' | ''
  /** Short-side pixels of the re-encoded output; 0 means a stream copy concat. */
  readonly shortSide: number
  /** Extra note recorded with the result when the requested engine is not the one used. */
  readonly note: string
}

/**
 * Normalize the node-level compose options.
 *
 * 合成没有云端通道：`engine` 只表示调用方的显式请求，实际引擎恒为本机 ffmpeg，
 * 因此不复述 `auto`；请求了不支持的值（含 `auto`）明确报错。
 * 分辨率只接受 720p / 1080p，留空表示逐段保留原尺寸（不重编码）。
 * @param options - node resolution and requested engine.
 * @returns the effective profile.
 */
export function composeProfileOf(options: { resolution?: string; engine?: string } = {}): ComposeProfile {
  const requested = explicitText(options.engine)
  if (requested !== '' && requested !== 'local' && requested !== 'volc') {
    throw new Error(
      `合成引擎只支持 local / volc，收到「${requested}」：合成只有本机 ffmpeg 时间线，超清请对成片跑「成片增强」`,
    )
  }
  const resolutionText = explicitText(options.resolution)
  if (resolutionText !== '' && resolutionText !== '720p' && resolutionText !== '1080p') {
    throw new Error(`合成分辨率只支持 720p / 1080p，或留空保留逐段原尺寸，收到「${resolutionText}」`)
  }
  const resolution: ComposeProfile['resolution'] =
    resolutionText === '720p' || resolutionText === '1080p' ? resolutionText : ''
  const requestedEngine: MediaEngine | null =
    requested === 'volc' ? 'volc' : requested === 'local' ? 'local' : null
  return {
    engine: 'local',
    requestedEngine,
    resolution,
    shortSide: resolution === '' ? 0 : targetShortSide(resolution),
    note: requestedEngine === 'volc'
      ? '火山 MediaKit 没有合成通道：本机 ffmpeg 已完成拼接，超清增强请对成片跑「成片增强」（engine=volc）'
      : '',
  }
}

/**
 * 阶段失败必须让任务失败：逐项结果、失败详情与已提交产物都留在项目里，
 * 这里只把失败如实抛给任务层，避免出现“阶段 failed 但 job succeeded”。
 * @param stage - 阶段名，拼进错误消息。
 * @param failures - 逐项失败描述。
 * @param details - 结构化失败详情，挂在错误的 `details` 上供调用方展示。
 */
function throwStageFailures(stage: string, failures: string[], results: unknown[]): never {
  const head = failures.slice(0, 3).join('；')
  const rest = failures.length > 3 ? ` 等 ${failures.length} 项` : ''
  throw Object.assign(
    new Error(`${stage}有 ${failures.length} 项失败：${head}${rest}；已生成的产物与失败详情保留在项目里`),
    { details: { stage, failures, results } },
  )
}

export async function composeEpisodes(pipe: PipelineContext, options: MediaOptions = {}): Promise<Record<string, unknown>> {
  const { project } = pipe
  const episodes = selectedEpisodes(project, options.episodes).filter(episode => episode.beats.some(beat => beat.videoFile))
  if (episodes.length === 0) throw new Error('还没有视频片段，无法合成')
  const profile = composeProfileOf(options)
  project.stages.compose = 'running'
  await pipe.save()
  const ffmpeg = await hasFfmpeg(pipe.signal)
  // 没有 ffmpeg 时只写合成清单、不提交产物，因此不需要任务身份；真正落产物前才要求 jobId。
  const writer = ffmpeg ? await MediaArtifactWriter.open(pipe) : null
  const results: Array<Record<string, unknown>> = []
  const failures: string[] = []
  pipe.progress(0, episodes.length, '合成成片')
  let index = 0
  try {
    for (const episode of episodes) {
      index += 1
      pipe.signal.throwIfAborted()
      const slotKey = `episode:${episode.index}:export`
      const claim = claimItem(pipe, 'compose', slotKey)
      if (claim.skipped) {
        if (claim.record === undefined || claim.record.status === 'succeeded') {
          results.push({
            episode: episode.index,
            composed: episode.finalFile !== undefined,
            finalFile: episode.finalFile ?? null,
            skipped: true,
          })
        } else {
          failures.push(`第 ${episode.index} 集：${claimBlockedLabel(claim.record)}`)
          results.push({ episode: episode.index, composed: false, error: claimBlockedLabel(claim.record) })
        }
        await pipe.save()
        pipe.progress(index, episodes.length, `跳过第 ${episode.index} 集合成`)
        continue
      }
      const dir = episodeDir(pipe.workspaceDir, project.id, episode.index)
      const composeRel = `ep${String(episode.index).padStart(3, '0')}/compose.json`
      const items = episode.beats.map(beat => ({
        beat: beat.index,
        title: beat.title,
        durationSec: beat.durationSec,
        frameFile: beat.frameFile || null,
        videoFile: beat.videoFile || null,
        audioFile: beat.audioFile || null,
        text: beatSpeechText(beat),
      }))
      claim.invoking()
      const composedFile = await composeEpisodeFile(pipe, writer, episode, profile)
      const note = composedFile?.note ?? 'ffmpeg 不可用：已写出合成清单，逐段产物保留'
      if (composedFile?.file != null) {
        claim.downloaded()
        if (composedFile.artifactId !== undefined) claim.commit(composedFile.artifactId)
        episode.finalFile = composedFile.file
        episode.stages.compose = 'done'
      } else {
        claim.fail(new Error(note))
        delete episode.finalFile
        episode.stages.compose = 'failed'
        failures.push(`第 ${episode.index} 集：${note}`)
      }
      await writeJson(join(dir, 'compose.json'), {
        episode: episode.index,
        title: episode.title,
        composed: composedFile?.file != null,
        note,
        // 合成通道只有本机 ffmpeg；请求的引擎与分辨率如实记录，避免把本地拼接说成云端合成。
        engine: 'local',
        requestedEngine: profile.requestedEngine,
        resolution: profile.resolution || null,
        items,
        subtitles: episode.srtFile || null,
        finalFile: episode.finalFile || null,
      })
      episode.composeFile = composeRel
      results.push({
        episode: episode.index,
        composed: composedFile?.file != null,
        finalFile: episode.finalFile || null,
        engine: 'local',
        resolution: profile.resolution || null,
        note,
      })
      await pipe.save()
      pipe.progress(index, episodes.length, `合成第 ${episode.index} 集`)
    }
  } finally {
    await writer?.close()
  }
  project.stages.compose = failures.length > 0 ? 'failed' : 'done'
  await pipe.save()
  // 有失败集数时让任务失败：合成清单、逐段产物与失败原因都已落盘，供重试与恢复使用。
  if (failures.length > 0) throwStageFailures('合成成片', failures, results)
  return { ffmpeg, engine: 'local', requestedEngine: profile.requestedEngine, resolution: profile.resolution || null, results }
}

interface ComposedEpisode {
  /** 主产物的项目内相对路径；`null` 表示合成失败或没有 ffmpeg。 */
  readonly file: string | null
  /** 如实的合成说明（引擎与分辨率）。 */
  readonly note: string
  /** 提交后的 Artifact id；没有提交时缺失。 */
  readonly artifactId?: string
}

/**
 * 用本机 ffmpeg 拼接一集，并把成片提交为 Artifact（槽位 `export`）。
 * 临时文件写在本次生成的独立目录里，成片原文件由 ArtifactStore 独占写入 artifacts/。
 */
async function composeEpisodeFile(
  pipe: PipelineContext,
  writer: MediaArtifactWriter | null,
  episode: EpisodeState,
  profile: ComposeProfile,
): Promise<ComposedEpisode | null> {
  if (writer === null) return null
  try {
    const ffDir = await writer.scratchDir(`compose-ep${episode.index}`)
    const parts: string[] = []
    // 指定分辨率时每段都要重编码成同一档位，否则拼接会因参数不一致失败。
    const scale = `scale='if(gt(iw,ih),-2,${profile.shortSide})':'if(gt(iw,ih),${profile.shortSide},-2)':flags=lanczos`
    const encode = profile.shortSide > 0
      ? ['-vf', scale, ...h264Args(profile.shortSide, profile.shortSide, await currentEncoder({ ffmpegPath: 'ffmpeg', run: async args => runProcess('ffmpeg', args, pipe.signal, 60_000) }))]
      : ['-c:v', 'copy']
    for (const beat of episode.beats) {
      if (!beat.videoFile) continue
      const video = absolute(pipe, beat.videoFile)
      if (video === null) continue
      const audio = absolute(pipe, beat.audioFile)
      if (audio) {
        const out = join(ffDir, `beat_${String(beat.index).padStart(3, '0')}.mp4`)
        const mux = await runProcess('ffmpeg', ['-y', '-i', video, '-i', audio, ...encode, '-c:a', 'aac', '-shortest', out], pipe.signal, 10 * 60 * 1000)
        if (mux.code !== 0) throw new Error(mux.stderr || 'ffmpeg 混流失败')
        parts.push(out)
      } else if (profile.shortSide > 0) {
        const out = join(ffDir, `beat_${String(beat.index).padStart(3, '0')}.mp4`)
        const scaled = await runProcess('ffmpeg', ['-y', '-i', video, ...encode, '-an', out], pipe.signal, 10 * 60 * 1000)
        if (scaled.code !== 0) throw new Error(scaled.stderr || 'ffmpeg 缩放失败')
        parts.push(out)
      } else {
        parts.push(video)
      }
    }
    if (parts.length === 0) throw new Error('没有可合成的视频片段')
    const listFile = join(ffDir, 'concat.txt')
    await writeText(listFile, parts.map(file => `file '${file.replace(/'/g, "'\\''")}'`).join('\n') + '\n')
    let final = `${writer.incomingPath(`final-ep${episode.index}`)}.mp4`
    const concat = await runProcess('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', final], pipe.signal, 30 * 60 * 1000)
    if (concat.code !== 0) throw new Error(concat.stderr || 'ffmpeg 拼接失败')
    const srt = absolute(pipe, episode.srtFile)
    let subtitled = false
    if (srt) {
      const subbed = `${writer.incomingPath(`final-subtitled-ep${episode.index}`)}.mp4`
      const embed = await runProcess('ffmpeg', ['-y', '-i', final, '-i', srt, '-c', 'copy', '-c:s', 'mov_text', subbed], pipe.signal, 10 * 60 * 1000)
      if (embed.code === 0) {
        final = subbed
        subtitled = true
      }
    }
    let note = subtitled ? '已合成并嵌入字幕' : '已合成'
    if (profile.resolution) note = `${note}（${profile.resolution}）`
    if (profile.note) note = `${note}；${profile.note}`
    const published = await writer.publish({
      key: `episode:${episode.index}:export`,
      slot: 'export',
      kind: 'video',
      sourceFile: final,
      provider: 'ffmpeg',
      model: `ffmpeg-${profile.resolution === '' ? 'copy' : profile.resolution}`,
      channel: 'local',
      prompt: episode.beats.map(beat => beatSpeechText(beat)).join('\n'),
      params: {
        engine: 'local',
        requestedEngine: profile.engine,
        resolution: profile.resolution === '' ? 'source' : profile.resolution,
        segments: parts.length,
        subtitles: subtitled,
      },
    })
    return { file: published.file, note, artifactId: published.artifact.artifactId }
  } catch (error) {
    if (pipe.signal.aborted) throw error
    return { file: null, note: `ffmpeg 合成失败：${error instanceof Error ? error.message.slice(0, 600) : String(error)}` }
  }
}

export interface EnhanceOptions extends MediaOptions {
  scene?: string
  toolVersion?: string
}

function targetShortSide(resolution?: string): number {
  const match = /(\d{3,4})/u.exec(resolution || '')
  const value = match ? Number(match[1]) : 1080
  return Math.min(2160, Math.max(480, Number.isFinite(value) ? value : 1080))
}

async function videoSize(pipe: PipelineContext, file: string): Promise<string> {
  try {
    const result = await runProcess('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height', '-of', 'csv=s=x:p=0', file,
    ], pipe.signal, 30_000)
    const match = /(\d+)x(\d+)/u.exec(result.stdout)
    return match ? `${match[1]}x${match[2]}` : ''
  } catch {
    return ''
  }
}

/** 本机 ffmpeg 增强：lanczos 把短边拉到目标尺寸并轻锐化，产物仍是本地文件。 */
async function enhanceVideoLocal(pipe: PipelineContext, source: string, dest: string, side: number): Promise<Record<string, unknown>> {
  const before = await videoSize(pipe, source)
  if (before) {
    const [width, height] = before.split('x').map(Number)
    if (Math.min(width ?? 0, height ?? 0) >= side) return { engine: '本机 ffmpeg', from: before, to: before, skipped: `成片已是 ${before}，短边不低于 ${side}，无需放大` }
  }
  const scale = `scale='if(gt(iw,ih),-2,${side})':'if(gt(iw,ih),${side},-2)':flags=lanczos`
  const codec = h264Args(side, side, await currentEncoder({ ffmpegPath: 'ffmpeg', run: async args => runProcess('ffmpeg', args, pipe.signal, 60_000) }))
  const result = await runProcess('ffmpeg', [
    '-y', '-i', source, '-vf', `${scale},unsharp=5:5:0.6:5:5:0.0`,
    ...codec,
    '-c:a', 'copy', '-movflags', '+faststart', dest,
  ], pipe.signal, 30 * 60 * 1000)
  if (result.code !== 0) throw new Error(result.stderr.slice(-600) || 'ffmpeg 增强失败')
  return { engine: '本机 ffmpeg', from: before || '未知', to: await videoSize(pipe, dest) || '未知', note: 'lanczos 放大 + 轻锐化，属于本地重编码，不是 AI 超分' }
}

/** 一次性临时文件（不在产物库内，不覆盖任何已有文件）；调用方负责删除所在目录。 */
async function stagedFile(pipe: PipelineContext, label: string): Promise<{ file: string; dir: string }> {
  const dir = join(projectDir(pipe.workspaceDir, pipe.project.id), INCOMING_DIR, `staged-${randomUUID()}`)
  await mkdir(dir, { recursive: true })
  return { file: join(dir, `${slug(label, 'media')}-${randomUUID()}`), dir }
}

/**
 * 成片画质增强：引擎由调用方显式选择——`volc` 走 AIPDD 多模态插件的火山 MediaKit 超分，
 * `local` 走本机 ffmpeg 放大。不再按 Key 有无代选通道（隐式 `auto`）。
 */
export async function enhanceEpisodes(pipe: PipelineContext, options: EnhanceOptions = {}): Promise<Record<string, unknown>> {
  const { project } = pipe
  const episodes = selectedEpisodes(project, options.episodes).filter(episode => episode.finalFile)
  if (episodes.length === 0) throw new Error('还没有合成成片，无法增强：先跑 drama_media(compose) 或 drama_run(through=final)')
  const engine = resolveEngine(options)
  const volc = engine === 'local' ? null : await probeVolc(pipe.ctx)
  const useVolc = Boolean(volc?.available)
  if (engine === 'volc' && !useVolc) throw new Error(`火山 MediaKit 未就绪：${volc?.detail}`)
  if (!useVolc && !(await hasFfmpeg(pipe.signal))) {
    throw new Error(`成片增强未就绪：火山 MediaKit 不可用（${volc?.detail || '未启用'}），本机也没有 ffmpeg 可用。`)
  }
  const side = targetShortSide(options.resolution)
  const results: Array<Record<string, unknown>> = []
  const failures: string[] = []
  // 产物写入器按需创建：跳过/已达标时不会提交新产物，也就不需要任务身份。
  const writerHolder: { current?: MediaArtifactWriter } = {}
  const writerOf = async (): Promise<MediaArtifactWriter> => {
    writerHolder.current ??= await MediaArtifactWriter.open(pipe)
    return writerHolder.current
  }
  pipe.progress(0, episodes.length, '成片增强')
  let index = 0
  try {
    for (const episode of episodes) {
      index += 1
      pipe.signal.throwIfAborted()
      const slotKey = `episode:${episode.index}:export`
      const claim = claimItem(pipe, 'enhance', slotKey)
      if (claim.skipped) {
        if (claim.record === undefined || claim.record.status === 'succeeded') {
          results.push({ episode: episode.index, enhanced: episode.enhancedFile ?? null, skipped: true })
        } else {
          failures.push(`第 ${episode.index} 集：${claimBlockedLabel(claim.record)}`)
          results.push({ episode: episode.index, error: claimBlockedLabel(claim.record) })
        }
        pipe.progress(index, episodes.length, `跳过增强第 ${episode.index} 集`)
        continue
      }
      const source = absolute(pipe, episode.finalFile)
      if (!source) throw new Error(`第 ${episode.index} 集成片文件不存在：${episode.finalFile}`)
      const dir = episodeDir(pipe.workspaceDir, project.id, episode.index)
      // 兼容旧布局：历史版本把增强成片固定写在 `epNNN/final.enhanced.mp4`。
      const legacy = join(dir, 'final.enhanced.mp4')
      if (!options.force && await stat(legacy).then(info => info.isFile()).catch(() => false)) {
        episode.enhancedFile = relativeOf(pipe, legacy)
        results.push({ episode: episode.index, enhanced: episode.enhancedFile, skipped: true })
        continue
      }
      let stage: { file: string; dir: string } | null = null
      try {
        stage = await stagedFile(pipe, `final-enhanced-ep${episode.index}`)
        let detail: Record<string, unknown>
        let provider = 'ffmpeg'
        let model = `ffmpeg-${String(side)}`
        let channel: Channel = 'local'
        let file = `${stage.file}.mp4`
        claim.invoking()
        if (useVolc && volc) {
          file = await enhanceVideoFile(pipe.ctx, {
            inputPath: source,
            destWithoutExt: stage.file,
            signal: pipe.signal,
            ...(options.resolution ? { resolution: options.resolution } : {}),
            ...(options.scene ? { scene: options.scene } : {}),
            ...(options.toolVersion ? { toolVersion: options.toolVersion } : {}),
            ...(options.enhanceModel || pipe.settings.enhanceModel ? { model: options.enhanceModel || pipe.settings.enhanceModel } : {}),
          })
          detail = { engine: '火山 AI MediaKit', from: await videoSize(pipe, source), to: await videoSize(pipe, file) }
          provider = 'volc'
          model = options.enhanceModel || pipe.settings.enhanceModel || 'mediakit-enhance'
          channel = 'host'
        } else {
          detail = await enhanceVideoLocal(pipe, source, file, side)
          if (detail.skipped) {
            // 已是目标尺寸：不提交新产物，沿用现有成片。
            episode.enhancedFile = relativeOf(pipe, source)
            results.push({ episode: episode.index, enhanced: episode.enhancedFile, ...detail })
            await pipe.save()
            pipe.progress(index, episodes.length, `增强第 ${episode.index} 集`)
            continue
          }
        }
        claim.downloaded()
        const published = await (await writerOf()).publish({
          key: slotKey,
          slot: 'export',
          kind: 'video',
          sourceFile: file,
          provider,
          model,
          channel,
          // 增强成片是派生版本：追加版本与谱系，但不悄悄替换用户已经选定的主选。
          keepPrimary: true,
          prompt: episode.title,
          params: {
            engine: useVolc ? 'volc' : 'local',
            resolution: options.resolution || '1080p',
            model,
            force: options.force === true,
          },
        })
        claim.commit(published.artifact.artifactId, published.artifact.cost)
        episode.enhancedFile = published.file
        results.push({ episode: episode.index, enhanced: episode.enhancedFile, ...detail })
      } catch (error) {
        if (!pipe.signal.aborted) claim.fail(error)
        // 取消不是失败：原样抛出，让任务进入 cancelled 而不是 failed。
        if (pipe.signal.aborted) throw error
        const message = error instanceof Error ? error.message : String(error)
        failures.push(`第 ${episode.index} 集：${message.slice(0, 400)}`)
        results.push({ episode: episode.index, error: message.slice(0, 400) })
      } finally {
        if (stage !== null) await rm(stage.dir, { recursive: true, force: true }).catch(() => undefined)
      }
      await pipe.save()
      pipe.progress(index, episodes.length, `增强第 ${episode.index} 集`)
    }
  } finally {
    await writerHolder.current?.close()
  }
  await pipe.save()
  // 有失败集数时让任务失败：成功集数的增强产物已提交，失败原因逐集保留在结果里。
  if (failures.length > 0) throwStageFailures('成片增强', failures, results)
  return { gateway: useVolc ? '火山 AI MediaKit' : '本机 ffmpeg', results }
}
