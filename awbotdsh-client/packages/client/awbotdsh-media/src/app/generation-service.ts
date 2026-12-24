import { jobSummary } from '../jobs-adapters.js'
import type { JobOperation } from '../jobs/step-journal.js'
import { throwContract } from '../contract/errors.js'
import { probeMediaGateway } from '../media/backend.js'
import {
  generatePrompts,
  generateScript,
  generateStory,
  ingestSource,
  optimizeStory,
  planCharacters,
  planEpisodes,
  planProps,
  planScenes,
  saveStory,
} from '../pipeline/content.js'
import type { PipelineContext } from '../pipeline/content.js'
import {
  composeEpisodes,
  enhanceEpisodes,
  generateAudio,
  generateFrames,
  generatePortraits,
  generateSceneImages,
  generateVideos,
  type MediaOptions,
} from '../pipeline/media.js'
import { loadProject, projectSummary } from '../store.js'
import { DEFAULT_VIDEO_RESOLUTION, VIDEO_RESOLUTIONS, type VideoResolution } from '../types.js'
import { AppService, RATIOS, asText } from './deps.js'

/** 显式视频分辨率：空串表示未指定；非 720p / 1080p 的值直接报错，不静默替换。 */
function explicitVideoResolution(value: unknown, where: string): '' | VideoResolution {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text === '') return ''
  if ((VIDEO_RESOLUTIONS as readonly string[]).includes(text)) return text as VideoResolution
  throw new Error(`视频分辨率只支持 720p / 1080p，收到「${text}」：请在${where}改选`)
}

/**
 * 视频分辨率：节点配置 → 调用参数 → 创作设置 videoResolution（默认 720p）。
 *
 * 这是调用方把用户选择显式下传，不是管道兜底：管道拿到的永远是确定档位，
 * 设置里也没有“未设置”，默认值本身就是用户可见的 720p。
 * @param values - 节点配置与调用参数里的显式值。
 * @param settings - 创作设置；`videoResolution` 为显式默认档位。
 */
export function videoResolutionOf(
  values: { request?: unknown; node?: unknown },
  settings: { videoResolution?: unknown },
): VideoResolution {
  const node = explicitVideoResolution(values.node, '画布「视频」节点里')
  const requested = explicitVideoResolution(values.request, '调用参数里')
  if (node !== '') return node
  if (requested !== '') return requested
  const configured = explicitVideoResolution(settings.videoResolution, '创作设置里')
  return configured === '' ? DEFAULT_VIDEO_RESOLUTION : configured
}

/** 显式引擎：空串表示未指定；`auto` 已移除，遇到即报错。 */
function explicitEngine(value: unknown): '' | 'volc' | 'local' {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text === '') return ''
  if (text === 'volc' || text === 'local') return text
  if (text === 'auto') throw new Error('engine=auto 已移除：请显式选择 engine=volc（火山 AI MediaKit）或 engine=local（本机 ffmpeg）')
  throw new Error(`引擎只支持 volc / local，收到「${text}」：超清增强请显式选择引擎`)
}

/**
 * 合成 / 增强引擎：显式值 → 通道自身的确定默认。
 *
 * - 合成只有本机 ffmpeg 时间线，默认 engine=local；
 * - 增强默认 engine=local（本机 ffmpeg 放大）；节点开着超清时用 engine=volc，
 *   缺 MediaKit 由管道给出「到设置 → 模型 → 第三方模型提供商 添加火山引擎 AI MediaKit」的可操作错误。
 * @param kind - 合成或增强。
 * @param values - 显式引擎与是否开启超清。
 */
export function mediaEngineOf(
  kind: 'compose' | 'enhance',
  values: { request?: unknown; node?: unknown; superResolution?: boolean },
): 'volc' | 'local' {
  const node = explicitEngine(values.node)
  if (node !== '') return node
  const requested = explicitEngine(values.request)
  if (requested !== '') return requested
  return kind === 'enhance' && values.superResolution === true ? 'volc' : 'local'
}

/** Generation 上下文：规划、图片、视频、音频、合成与增强的用例编排，以及任务进度查询。 */
export class GenerationService extends AppService {
  startRun(
    id: string,
    options: {
      through?: 'text' | 'media' | 'final'
      force?: boolean
      targetEpisodes?: number
      targetBeats?: number
      /** 显式视频分辨率；省略时用创作设置 videoResolution（默认 720p）。 */
      resolution?: string
      /** 显式合成/增强引擎；一键生产默认 engine=local（本机 ffmpeg）。 */
      engine?: string
      owner?: string
      /** 恢复来源 job：只重跑失败 Step，已提交 Step 跳过（不重复扣费）。 */
      resumeFrom?: string
    } = {},
  ): Record<string, unknown> {
    const through = options.through || 'text'
    // 媒体阶段的分辨率/引擎在启动前就确定：调用参数 → 创作设置 videoResolution（默认 720p）。
    // 非法值在这里立刻报错，不创建注定失败的媒体任务；文本阶段不需要分辨率。
    const resolution = through === 'text' ? '' : videoResolutionOf({ request: options.resolution }, this.currentSettings())
    const operation: JobOperation = {
      kind: 'run',
      projectId: id,
      label: '一键生产',
      params: {
        through,
        force: options.force === true,
        targetEpisodes: options.targetEpisodes ?? null,
        targetBeats: options.targetBeats ?? null,
        resolution,
        ...(options.engine === undefined ? {} : { engine: options.engine }),
      },
    }
    return this.submitOperation(id, '一键生产', operation, (controls, steps) => this.withProject(id, controls, async (pipe) => {
      const project = pipe.project
      if (!project.bible) await ingestSource(pipe)
      if (project.episodes.length === 0 || options.force) {
        await planEpisodes(pipe, options.targetEpisodes || project.style.targetEpisodes)
      }
      for (const episode of project.episodes) {
        if (!episode.story || options.force) await generateStory(pipe, episode.index)
      }
      for (const episode of project.episodes) {
        if (episode.beats.length === 0 || options.force) {
          await generateScript(pipe, episode.index, options.targetBeats || project.style.targetBeats)
        }
      }
      if (project.characters.length === 0 || options.force) await planCharacters(pipe)
      if (project.scenes.length === 0 || options.force) await planScenes(pipe)
      if (project.props.length === 0) await planProps(pipe)
      if (project.stages.prompts !== 'done' || options.force) await generatePrompts(pipe)
      if (through === 'text') return { through, project: projectSummary(project) }

      const media = await probeMediaGateway(this.ctx)
      if (!media.available) throw new Error(`文本主链已完成；媒体阶段未执行：${media.detail}`)
      const mediaOptions = { resolution, ...(options.force ? { force: true } : {}) }
      try {
        await generatePortraits(pipe, mediaOptions)
        await generateSceneImages(pipe, mediaOptions)
        await generateFrames(pipe, mediaOptions)
        await generateVideos(pipe, mediaOptions)
        await generateAudio(pipe, mediaOptions)
        // 合成只有本机 ffmpeg：显式传 engine=local，分辨率留空表示逐段保留原尺寸。
        if (through === 'final') {
          await composeEpisodes(pipe, { engine: mediaEngineOf('compose', { request: options.engine }) })
        }
      } finally {
        // 图片产物的像素尺寸已在提交 Artifact 时写入；这里只补齐旧文件与视频尺寸。
        await this.backfillMediaSizes(pipe, false)
      }
      return { through, project: projectSummary(project) }
    }, steps), {
      ...(options.owner === undefined ? {} : { owner: options.owner }),
      ...(options.resumeFrom === undefined ? {} : { resumeFrom: options.resumeFrom }),
    })
  }

  startIngest(id: string): Record<string, unknown> {
    return this.submit(id, '小说解析', controls => this.withProject(id, controls, pipe => ingestSource(pipe)))
  }

  startEpisodes(id: string, count?: number): Record<string, unknown> {
    return this.submit(id, '分集规划', controls => this.withProject(id, controls, pipe =>
      planEpisodes(pipe, Number(count) || pipe.project.style.targetEpisodes)))
  }

  startStory(id: string, episode?: number, notes?: string): Record<string, unknown> {
    return this.submit(id, notes ? '故事优化' : '故事生成', async (controls) => {
      const project = await loadProject(this.workspaceDir, id)
      const targets = episode ? [episode] : project.episodes.map(item => item.index)
      if (targets.length === 0) throw new Error('还没有分集，请先规划分集')
      const results: Record<string, unknown>[] = []
      controls.progress(0, targets.length, '生成故事')
      for (let index = 0; index < targets.length; index += 1) {
        const target = targets[index]
        if (target === undefined) continue
        const fresh = await loadProject(this.workspaceDir, id)
        const pipe = this.pipe(fresh, controls)
        const episodeState = notes
          ? await optimizeStory(pipe, target, notes)
          : await generateStory(pipe, target)
        results.push({ episode: target, title: episodeState.title, storyChars: episodeState.story.length })
        controls.progress(index + 1, targets.length, `第 ${target} 集故事完成`)
      }
      return { episodes: results }
    })
  }

  async saveStoryText(id: string, episode: number, story: string): Promise<Record<string, unknown>> {
    const project = await loadProject(this.workspaceDir, id)
    const pipe = this.pipe(project, null)
    const saved = await saveStory(pipe, episode, story)
    return { episode: saved.index, storyChars: saved.story.length, project: projectSummary(project) }
  }

  startScript(id: string, episode?: number, beats?: number): Record<string, unknown> {
    return this.submit(id, '剧本生成', async (controls) => {
      const project = await loadProject(this.workspaceDir, id)
      const targets = episode ? [episode] : project.episodes.map(item => item.index)
      if (targets.length === 0) throw new Error('还没有分集，请先规划分集')
      const results: Record<string, unknown>[] = []
      controls.progress(0, targets.length, '生成分镜')
      for (let index = 0; index < targets.length; index += 1) {
        const target = targets[index]
        if (target === undefined) continue
        const fresh = await loadProject(this.workspaceDir, id)
        const pipe = this.pipe(fresh, controls)
        const episodeState = await generateScript(pipe, target, Number(beats) || fresh.style.targetBeats)
        results.push({ episode: target, title: episodeState.title, beats: episodeState.beats.length })
        controls.progress(index + 1, targets.length, `第 ${target} 集分镜完成`)
      }
      return { episodes: results }
    })
  }

  startPlan(id: string, kind: 'characters' | 'scenes' | 'props'): Record<string, unknown> {
    return this.submit(id, kind === 'characters' ? '人物规划' : kind === 'scenes' ? '场景规划' : '道具规划', controls =>
      this.withProject(id, controls, async (pipe) => {
        if (kind === 'characters') return { characters: (await planCharacters(pipe)).length }
        if (kind === 'scenes') return { scenes: (await planScenes(pipe)).length }
        return { props: (await planProps(pipe)).length }
      }))
  }

  startPrompts(id: string): Record<string, unknown> {
    return this.submit(id, '分镜提示词', controls => this.withProject(id, controls, pipe => generatePrompts(pipe)))
  }

  startMedia(
    id: string,
    kind: string,
    options: {
      episode?: number
      force?: boolean
      resolution?: string
      engine?: string
      params?: Record<string, unknown>
      /** 恢复来源 job：已提交 Step 跳过，只重跑失败 Step。 */
      resumeFrom?: string
    } = {},
  ): Record<string, unknown> {
    const labels: Record<string, string> = {
      portraits: '人物定妆照',
      scenes: '场景图',
      frames: '首帧',
      videos: '视频片段',
      audio: '配音',
      compose: '合成成片',
      enhance: '成片增强',
    }
    if (!labels[kind]) throw new Error('kind 只能是 portraits / scenes / frames / videos / audio / compose / enhance')
    const episodes = options.episode ? [options.episode] : undefined
    const nodeOptions = mediaParamsOf(options.params)
    const rawParams = options.params && typeof options.params === 'object' ? options.params : {}
    // 分辨率 / 引擎在任务启动前解析完：节点配置 → 请求参数 → 创作设置（视频默认 videoResolution）。
    // 视频必填确定档位；合成留空即逐段原尺寸；合成固定 engine=local，增强默认 local、开超清则 volc。
    const resolution = kind === 'videos'
      ? videoResolutionOf({ request: options.resolution, node: rawParams.resolution }, this.currentSettings())
      : kind === 'compose' || kind === 'enhance'
        ? explicitVideoResolution(rawParams.resolution, '画布节点里') ||
          explicitVideoResolution(options.resolution, '调用参数里')
        : ''
    const engine = kind === 'compose' || kind === 'enhance'
      ? mediaEngineOf(kind, {
        request: options.engine,
        node: rawParams.engine,
        superResolution: nodeOptions.superResolution === true,
      })
      : ''
    const mediaOptions = {
      ...(episodes ? { episodes } : {}),
      ...(options.force ? { force: true } : {}),
      ...nodeOptions,
      ...(resolution === '' ? {} : { resolution }),
      ...(engine === '' ? {} : { engine }),
    }
    return this.runMedia(id, kind, labels[kind], mediaOptions, {
      ...(options.resumeFrom === undefined ? {} : { resumeFrom: options.resumeFrom }),
    })
  }

  /**
   * 提交一个媒体生成任务：操作描述里保留最终媒体参数，恢复时按同一参数重放。
   * @param id - 项目 id。
   * @param kind - 媒体阶段（portraits/scenes/frames/videos/audio/compose/enhance）。
   * @param label - 展示用任务名。
   * @param mediaOptions - 已解析的媒体参数（不含未解析隐式值）。
   * @param options - `resumeFrom` 为恢复来源 job。
   */
  private runMedia(
    id: string,
    kind: string,
    label: string,
    mediaOptions: MediaOptions,
    options: { resumeFrom?: string } = {},
  ): Record<string, unknown> {
    const operation: JobOperation = {
      kind: 'media',
      projectId: id,
      label: kind,
      params: { kind, options: mediaOptions },
    }
    return this.submitOperation(id, label, operation, (controls, steps) => this.withProject(id, controls, pipe =>
      this.executeMedia(pipe, kind, mediaOptions), steps), {
      ...(options.resumeFrom === undefined ? {} : { resumeFrom: options.resumeFrom }),
    })
  }

  /** 执行一个媒体阶段；已提交 Step 由管道内的检查点跳过，取消后不再提交。 */
  private async executeMedia(pipe: PipelineContext, kind: string, mediaOptions: MediaOptions): Promise<unknown> {
    let result: unknown
    try {
      if (kind === 'portraits') result = await generatePortraits(pipe, mediaOptions)
      else if (kind === 'scenes') result = await generateSceneImages(pipe, mediaOptions)
      else if (kind === 'frames') result = await generateFrames(pipe, mediaOptions)
      else if (kind === 'videos') result = await generateVideos(pipe, mediaOptions)
      else if (kind === 'audio') result = await generateAudio(pipe, mediaOptions)
      else if (kind === 'enhance') result = await enhanceEpisodes(pipe, mediaOptions)
      else result = await composeEpisodes(pipe, mediaOptions)
    } finally {
      // 部分条目失败时也要把已生成产物的尺寸写回；图片尺寸已随 Artifact 元数据写入，
      // 这里只补齐旧产物与视频（ffprobe）尺寸。
      if (kind === 'portraits' || kind === 'scenes' || kind === 'frames' || kind === 'videos') {
        await this.backfillMediaSizes(pipe, false)
      }
    }
    return result
  }

  /**
   * 任务状态 / 列表：归属只读提交时登记的显式元数据（`JobProjects`），标签仅作展示。
   *
   * 未登记的任务不猜测项目：它仍在全局任务列表可见，但不会因标签文本被挂到某个项目。
   * 返回字段与改造前一致（id/projectId/projectIdKnown/label/status…）。
   * @param projectId - 只看该项目；省略时返回任务注册表可见的全部任务。
   * @param jobId - 单个任务 id；未知 id 由注册表抛错（与改造前一致）。
   */
  status(projectId?: string, jobId?: string): Record<string, unknown> {
    const jobs = this.jobs
    if (jobs === null) return jobId ? { job: null } : { jobs: [] }
    const jobProjects = this.deps.jobProjects
    if (jobId) {
      const view = jobProjects.view(jobs.get(jobId as Parameters<typeof jobs.get>[0]))
      return { job: this.withSteps(jobId, { ...view }) }
    }
    return {
      jobs: jobs.list()
        .filter(job => projectId === undefined || jobProjects.projectIdOf(job.id) === projectId)
        .map(job => this.withSteps(String(job.id), jobSummary(jobProjects.view(job)))),
    }
  }

  /**
   * 断点恢复：只重跑失败且可重试的 Step，已提交 Step 跳过（不重复扣费/产物）。
   *
   * 幂等键沿用被恢复任务的键；没有可恢复 Step（未登记检查点、全部成功、
   * 只有不可重试失败、或已取消）一律显式 409，不重启整条链路。
   * @param jobId - 要恢复的任务。
   * @returns 新任务的 `{ jobId, projectId, resumedFrom, steps }`。
   */
  resumeJob(jobId: string): Record<string, unknown> {
    const jobs = this.jobs
    if (jobs === null) throw new Error(`任务 ${jobId} 不存在`)
    const job = jobs.get(jobId as Parameters<typeof jobs.get>[0])
    const hostStatus = job.status
    if (hostStatus === 'running' || hostStatus === 'stopping') {
      throwContract({
        code: 'CONFLICT',
        message: `任务 ${jobId} 仍在运行，无需恢复`,
        requestId: 'local',
        details: { reason: 'job_running', implemented: true },
      })
    }
    if (hostStatus === 'killed') {
      throwContract({
        code: 'CONFLICT',
        message: `任务 ${jobId} 已被取消：恢复只重跑失败 Step，取消的任务请重新发起`,
        requestId: 'local',
        details: { reason: 'job_cancelled', implemented: true },
      })
    }
    if (hostStatus === 'completed') {
      throwContract({
        code: 'CONFLICT',
        message: `任务 ${jobId} 已成功完成，没有可恢复的 Step`,
        requestId: 'local',
        details: { reason: 'no_resumable_steps', implemented: true },
      })
    }
    const operation = this.journal.operationOf(jobId)
    if (operation === undefined) {
      throwContract({
        code: 'CONFLICT',
        message: `任务 ${jobId} 没有 Step 检查点，无法恢复`,
        requestId: 'local',
        details: { reason: 'checkpoint_missing', implemented: true },
      })
    }
    const plan = this.journal.resumePlan(jobId)
    if (plan.retryable.length === 0) {
      throwContract({
        code: 'CONFLICT',
        message: `任务 ${jobId} 没有可恢复 Step：失败项不可重试或已达重试上限`,
        requestId: 'local',
        details: {
          reason: 'no_resumable_steps',
          implemented: true,
          steps: this.journal.failuresOf(jobId),
        },
      })
    }
    const resumed = this.replay(operation, jobId)
    return {
      jobId: asText((resumed as { id?: unknown }).id),
      projectId: operation.projectId,
      resumedFrom: jobId,
      // 幂等键沿用被恢复任务的键；逐条列出本次要重跑的 Step。
      steps: plan.retryable.map(step => ({ stepId: step.id, kind: step.kind, key: step.key, attempt: step.attempt })),
    }
  }

  cancelJob(jobId: string): Record<string, unknown> {
    const jobs = this.jobs
    if (jobs === null) throw new Error(`任务 ${jobId} 不存在`)
    const job = jobs.get(jobId as Parameters<typeof jobs.get>[0])
    const cancel = jobs.kill(job.id, undefined, '用户取消')
    // 取消后不再提交：未完成 Step 标为 cancelled，已提交 Step 保留。
    this.journal.cancelUnfinished(String(job.id))
    return { job: { ...job, cancel } }
  }

  /** 按操作描述重放一次可恢复任务；只支持登记过的媒体/一键生产入口。 */
  private replay(operation: JobOperation, sourceJobId: string): Record<string, unknown> {
    if (operation.kind === 'media') {
      const kind = typeof operation.params.kind === 'string' ? operation.params.kind : ''
      const options = operation.params.options
      if (kind === '' || typeof options !== 'object' || options === null) {
        throwContract({
          code: 'CONFLICT',
          message: `任务 ${sourceJobId} 的操作描述不完整，无法恢复`,
          requestId: 'local',
          details: { reason: 'operation_not_resumable', implemented: true },
        })
      }
      return this.runMedia(operation.projectId, kind, kind, options, { resumeFrom: sourceJobId })
    }
    if (operation.kind === 'run') {
      const params = operation.params
      const through = params.through === 'media' || params.through === 'final' ? params.through : 'text'
      return this.startRun(operation.projectId, {
        through,
        ...(params.force === true ? { force: true } : {}),
        ...(typeof params.targetEpisodes === 'number' ? { targetEpisodes: params.targetEpisodes } : {}),
        ...(typeof params.targetBeats === 'number' ? { targetBeats: params.targetBeats } : {}),
        ...(typeof params.resolution === 'string' && params.resolution !== '' ? { resolution: params.resolution } : {}),
        ...(typeof params.engine === 'string' ? { engine: params.engine } : {}),
        resumeFrom: sourceJobId,
      })
    }
    throwContract({
      code: 'CONFLICT',
      message: `任务 ${sourceJobId} 不是可恢复的生成任务`,
      requestId: 'local',
      details: { reason: 'operation_not_resumable', implemented: true },
    })
  }

  /** 任务视图补上 Step 检查点与成本汇总；没有检查点的旧任务保持原字段。 */
  private withSteps(jobId: string, view: Record<string, unknown>): Record<string, unknown> {
    const record = this.journal.read(jobId)
    if (record === undefined) return view
    const cost = this.journal.costSummary(jobId)
    return {
      ...view,
      steps: record.steps.map(step => ({
        id: step.id,
        kind: step.kind,
        key: step.key,
        status: step.status,
        attempt: step.attempt,
        artifactIds: [...step.artifactIds],
        ...(step.error === undefined ? {} : { error: { ...step.error } }),
        cost: { ...step.cost },
      })),
      ...(cost === undefined ? {} : { cost }),
    }
  }
}

/** 项目内相对路径（不含协议、不以 / 开头、不含 .. 段）：如 `references/a.png`。 */
function isProjectRelativeReference(url: string): boolean {
  if (!url || url.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(url)) return false
  return !url.split(/[\\/]/).some(part => part === '..')
}

/**
 * 节点配置 → 生成参数（白名单）。
 *
 * 配置值来自前端自由结构，越界或类型不符一律丢弃而不是报错：
 * 一个坏值不该让整次生成失败，但也绝不能原样透传给上游。
 * @param raw - 配置层写入的参数集合。
 * @returns 可安全用于生成流程的参数。
 */
export function mediaParamsOf(raw: Record<string, unknown> | undefined): {
  prompt?: string
  size?: string
  ratio?: string
  durationSec?: number
  resolution?: string
  /** 合成/增强引擎；合成只认本机 ffmpeg，volc 仅表示随后走成片增强。 */
  engine?: 'auto' | 'volc' | 'local'
  superResolution?: boolean
  enhanceModel?: string
  references?: string[]
  imageModel?: string
  videoModel?: string
  ttsModel?: string
  voice?: string
} {
  const result: {
    prompt?: string
    size?: string
    ratio?: string
    durationSec?: number
    resolution?: string
    engine?: 'auto' | 'volc' | 'local'
    superResolution?: boolean
    enhanceModel?: string
    references?: string[]
    imageModel?: string
    videoModel?: string
    ttsModel?: string
    voice?: string
  } = {}
  if (!raw || typeof raw !== 'object') return result
  const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : ''
  if (prompt) result.prompt = prompt.slice(0, 4000)
  // Model ids come from the host catalog; only a plain id-shaped string is forwarded.
  for (const key of ['imageModel', 'videoModel', 'ttsModel'] as const) {
    const value = typeof raw[key] === 'string' ? raw[key].trim() : ''
    if (value && value.length <= 200 && /^[\w.:\/-]+$/u.test(value)) result[key] = value
  }
  const voice = typeof raw.voice === 'string' ? raw.voice.trim() : ''
  if (voice && voice.length <= 100) result.voice = voice
  const size = typeof raw.size === 'string' ? raw.size.trim() : ''
  if (/^\d{2,4}x\d{2,4}$/u.test(size)) result.size = size
  const ratio = typeof raw.ratio === 'string' ? raw.ratio.trim() : ''
  if ((RATIOS as readonly string[]).includes(ratio)) result.ratio = ratio
  const resolution = typeof raw.resolution === 'string' ? raw.resolution.trim() : ''
  if (resolution === '720p' || resolution === '1080p') result.resolution = resolution
  const engine = typeof raw.engine === 'string' ? raw.engine.trim() : ''
  if (engine === 'auto' || engine === 'volc' || engine === 'local') result.engine = engine
  if (raw.superResolution === true || raw.superResolution === 'on') result.superResolution = true
  const enhanceModel = typeof raw.enhanceModel === 'string' ? raw.enhanceModel.trim() : ''
  if (enhanceModel && enhanceModel.length <= 200 && /^[\w.:/-]+$/u.test(enhanceModel)) result.enhanceModel = enhanceModel
  const referenceUrl = (item: unknown): string => {
    if (typeof item === 'string') return item.trim()
    if (item && typeof item === 'object' && typeof (item as { url?: unknown }).url === 'string') return (item as { url: string }).url.trim()
    return ''
  }
  // 参考地址允许公网地址、本地外链与项目内媒体地址：本地素材在生成时按需上传为公网地址。
  const references = Array.isArray(raw.references)
    ? [...new Set(raw.references
      .map(referenceUrl)
      .filter(url => /^(https?:\/\/|\/drama-asset\/|\/drama-media\/)/i.test(url) || isProjectRelativeReference(url))
      .map(url => url.slice(0, 2000)))]
    : []
  if (references.length > 0) result.references = references.slice(0, 8)
  const duration = Number(raw.durationSec)
  if (Number.isFinite(duration) && duration >= 2 && duration <= 30) result.durationSec = Math.round(duration)
  return result
}
