import { isAbsolute, join, sep } from 'node:path'
import type { JobStarter } from '../jobs-adapters.js'
import {
  applyPreset,
  createPresetFromProject,
  deletePreset,
  listPresets,
  renamePreset,
} from '../tools/aipddcut/presets.js'
import {
  createCustomTemplate,
  customTemplateCoverFile,
  deleteCustomTemplate,
  listCustomTemplates,
  renameCustomTemplate,
} from '../tools/aipddcut/custom-templates.js'
import {
  draftCoverFile,
  listDrafts,
  listTrashedDrafts,
  runDraftAction,
  type DraftActionInput,
} from '../tools/aipddcut/library.js'
import { featuredTemplatePreviewRelative, listTemplates } from '../tools/aipddcut/templates.js'
import type { AipddCutToolBridge } from '../tools/aipddcut/tools.js'
import { saveProjectDraft } from '../tools/aipddcut/draft.js'
import { loadProject as loadAipddCutProject } from '../tools/aipddcut/project.js'
import { exportNle, fromAipddCutProject, NLE_EXTENSIONS, type NleFormat } from '../tools/aipddcut/nle-export.js'
import {
  automationRoot,
  buildAutomationDraft,
  createAutomationRecord,
  listAutomationRecords,
  listRecentAutomationRecords,
  loadAutomationRecord,
  newAutomationId,
  normalizeAutomationInput,
  normalizePlan,
  openAutomationEditor,
  planAutomation,
  previewFileOf,
  probeAutomationAssets,
  renderAutomationPreview,
  replanSegment,
  resumeAutomation,
  reviewAutomationPreview,
  saveAutomationRecord,
} from '../tools/aipddcut/automation.js'
import type { AutomationRecord } from '../tools/aipddcut/automation-types.js'
import type { PlanAutomationOptions } from '../tools/aipddcut/automation.js'
import {
  addEditorClip,
  editorDocumentFromDraft,
  editorRoot,
  exportEditorDraft,
  listEditorDocuments,
  loadEditorDocument,
  normalizeEditorDocument,
  removeEditorClip,
  safeEditorId,
  saveEditorDocument,
  splitEditorClip,
  updateEditorClip,
} from '../tools/aipddcut/editor-persist.js'
import { renderEditorDocument, type RenderCodec, type RenderQuality } from '../tools/aipddcut/editor-render.js'
import { planSeparatedClips, separateClipAudio } from '../tools/aipddcut/editor-audio-separate.js'
import { extractVideoFrame, readImageBytes } from '../tools/aipddcut/asset-vision.js'
import { ffmpegCommand } from '../tools/aipddcut/process.js'
import { AUTOMATION_CANCELLED_ERROR, applyJobTerminal } from '../tools/aipddcut/job-state.js'
import type { DetectedEditor } from '../tools/aipddcut/editor.js'
import { AppService, asText } from './deps.js'

/**
 * Persisted automation record plus the backend job executing it.
 * The record schema itself lives in aipddcut-automation-types; the job link is
 * written by this service and is the single source of truth for the record's
 * terminal status (see aipddcut-job-state).
 */
type AutomationRecordWithJob = AutomationRecord & { jobId?: string }

/** 分区块容错的错误文案：带上区块名与原因，面板可直接展示。 */
function libraryErrorText(area: string, reason: unknown): string {
  const detail = reason instanceof Error ? reason.message : String(reason)
  return `${area}读取失败：${detail}`
}

/** 模型网关里的模型标识：`provider|model`；不是该形状时返回 undefined（交给默认解析）。 */
function parseModelSelection(value: string): { provider: string; model: string } | undefined {
  const raw = value.trim()
  const index = raw.indexOf('|')
  if (index <= 0 || index === raw.length - 1) return undefined
  return { provider: raw.slice(0, index), model: raw.slice(index + 1) }
}

/** Tools 上下文（AIPDDCut 分支）：AI 剪映自动化、草稿、预设与编辑器。 */
export class AipddCutService extends AppService {
  /** 记录关联 job 的只读投影；没有关联、宿主没任务服务或 job 已不存在时为 null。 */
  private jobSnapshotOf(jobId: string): ReturnType<JobStarter['get']> | null {
    const id = jobId.trim()
    const jobs = this.jobs
    if (id === '' || jobs === null) return null
    try {
      return jobs.get(id as Parameters<JobStarter['get']>[0])
    } catch {
      return null
    }
  }

  /**
   * 把记录的终态对齐到关联 job（job 是单一真相），有变化才落盘。
   * 读接口与恢复入口都用它，保证 panel 看到的 done/failed/cancelled 一定来自 job 结算，
   * 阶段名、计划、草稿、预览等其余字段原样保留。
   */
  private async alignRecordFromJob(record: AutomationRecord): Promise<AutomationRecord> {
    const jobId = record.jobId ?? ''
    if (jobId.trim() === '') return record
    const aligned = applyJobTerminal(record, this.jobSnapshotOf(jobId))
    if (aligned === record) return record
    Object.assign(record, aligned)
    try {
      await saveAutomationRecord(record)
    } catch {
      // 读接口不因记录写盘失败而失败；返回值仍以 job 派生结果为准。
    }
    return record
  }

  /**
   * 素材看图理解：配置了视觉模型时，图片直接读取、视频抽中间帧，
   * 交给视觉模型描述画面。未配置或宿主不可用时返回 undefined，规划退回纯文本。
   */
  private assetDescriber(): PlanAutomationOptions['describeAssets'] {
    const vision = this.currentSettings().visionSelection
    if (!vision?.provider || !vision.model) return undefined
    return async (asset, signal) => {
      const image = asset.kind === 'image'
        ? await readImageBytes(asset.path)
        : await extractVideoFrame(asset.path, asset.durationMs, signal ?? new AbortController().signal, ffmpegCommand())
      return await this.llm.complete({
        system: '你是视频素材分析助手。用一句中文（不超过 40 字）描述画面主体、场景和可用于哪类镜头；不要猜测画面外信息。',
        user: `素材文件：${asset.name}（${asset.kind}）。请看图描述。`,
        images: [image],
        maxTokens: 300,
        ...(signal === undefined ? {} : { signal }),
      })
    }
  }

  /** 让 AWBotDSH 文本模型把主题拆成分镜；只读本机素材，不生成媒体。 */
  async planAipddCutAutomation(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const input = normalizeAutomationInput(body, this.currentSettings())
    return { plan: await planAutomation(this.llm, input, undefined, { describeAssets: this.assetDescriber() }) }
  }

  /** 只重写方案里的一段；返回新方案，可再交给运行/生成草稿。 */
  async replanAipddCutSegment(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const input = normalizeAutomationInput(body, this.currentSettings())
    const plan = normalizePlan(body.plan, input, [])
    const index = Number(body.segmentIndex)
    const instruction = typeof body.instruction === 'string' ? body.instruction : ''
    return { plan: await replanSegment(this.llm, input, plan, index, instruction) }
  }

  /**
   * AI 润色剪辑文档：重写文字层文案、修正字幕标点，只改文案字段，不动时间线。
   * 走 AWBotDSH 文本模型（由用户已配置的模型选择），模型失败时原样返回并报错。
   * @param body - `{ documentId, instruction? }`。
   */
  async aipddcutEditorPolish(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const documentId = asText(body.documentId)
    const document = await loadEditorDocument(documentId)
    const instruction = asText(body.instruction) || '润色文案：补全标点、去掉口头禅，保持原意和长度相近'
    const target = document.clips.filter(clip => clip.kind === 'text' || clip.text !== '')
    if (target.length === 0) return { ok: true, document, changed: 0 }
    const reply = await this.llm.complete({
      system: '你是剪辑文案编辑。按 JSON 返回 {"items":[{"id":"片段id","text":"改写后的文案"}]}，只改写给出的条目，不要新增。',
      user: `${instruction}\n\n${JSON.stringify(target.map(clip => ({ id: clip.id, text: clip.text || clip.name })), null, 2)}`,
      maxTokens: 4000,
    })
    let rewritten: Array<{ id: string; text: string }> = []
    try {
      const parsed = JSON.parse(reply) as { items?: Array<{ id?: unknown; text?: unknown }> }
      rewritten = (parsed.items ?? [])
        .filter(item => typeof item.id === 'string' && typeof item.text === 'string')
        .map(item => ({ id: item.id as string, text: item.text as string }))
    } catch {
      throw new Error('模型没有返回合法 JSON，未改动文档')
    }
    let next = document
    let changed = 0
    for (const item of rewritten) {
      const clip = next.clips.find(entry => entry.id === item.id)
      if (clip === undefined) continue
      next = updateEditorClip(next, item.id, { text: item.text.slice(0, 500) })
      changed += 1
    }
    const saved = changed === 0 ? document : await saveEditorDocument(next)
    return { ok: true, changed, document: saved }
  }

  /**
   * AI Agent 指令：文本模型把自然语言转成受限操作列表，返回给面板执行。
   * 模型只产出操作建议；真正应用到文档与二次校验在面板侧（editor-agent.ts）完成。
   * @param body - `{ documentId, instruction, context? }`。
   */
  async aipddcutEditorAgent(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const documentId = asText(body.documentId)
    const document = await loadEditorDocument(documentId)
    const instruction = asText(body.instruction).slice(0, 1000)
    if (instruction === '') throw new Error('请描述要做的剪辑操作')
    const context = body.context !== null && typeof body.context === 'object' ? body.context : {
      documentId,
      playheadUs: document.playheadUs,
      tracks: document.tracks.map(track => ({ id: track.id, kind: track.kind, name: track.name })),
      clips: document.clips.map(clip => ({
        id: clip.id, trackId: clip.trackId, name: clip.name, kind: clip.kind,
        startUs: clip.startUs, durationUs: clip.durationUs,
      })),
    }
    const reply = await this.llm.complete({
      system: [
        '你是视频剪辑 Agent。把用户的一句话指令转成操作列表，只输出 JSON：{"reply":"给用户的一句话说明","ops":[...]}。',
        '可用操作（只能用这些，且只能作用于上下文中已有的片段/轨道）：',
        '- {"action":"seek","positionUs":微秒}',
        '- {"action":"move","clipId":"...","trackId":"可选","startUs":微秒}',
        '- {"action":"trim","clipId":"...","durationUs":微秒}',
        '- {"action":"speed","clipId":"...","speed":0.1-10}',
        '- {"action":"volume","clipId":"...","volume":0-2}',
        '- {"action":"rename","clipId":"...","name":"..."}',
        '- {"action":"remove","clipId":"..."}',
        '- {"action":"ripple","clipId":"..."}',
        '- {"action":"split","clipId":"...","positionUs":微秒}',
        '- {"action":"addTrack","kind":"video|audio"}',
        '时间单位统一为微秒。无法执行时 ops 留空并在 reply 里说明原因。',
      ].join('\n'),
      user: `指令：${instruction}\n\n当前工程：\n${JSON.stringify(context, null, 2)}`,
      maxTokens: 2000,
      purpose: 'repair',
    })
    let parsed: { reply?: unknown; ops?: unknown } = {}
    try {
      parsed = JSON.parse(reply) as { reply?: unknown; ops?: unknown }
    } catch {
      throw new Error('模型没有返回合法 JSON，请换个说法重试')
    }
    const ops = Array.isArray(parsed.ops) ? parsed.ops.slice(0, 30) : []
    return { reply: typeof parsed.reply === 'string' ? parsed.reply.slice(0, 500) : '', ops }
  }

  /**
   * 视频剪辑文档的统一动作入口：list / get / create / save / addClip / updateClip / removeClip / splitClip / separateAudio。
   * 与 Agent 工具读写同一份存储，面板保存后 agent 立即可见。
   */
  /**
   * 把本地剪辑项目导出成其他 NLE 的工程文件（Premiere XML / FCPXML / EDL）。
   * @param body - `projectId` 与 `format`。
   * @returns 工程内容与文件扩展名。
   */
  async aipddcutNleExport(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const projectId = asText(body.projectId)
    if (projectId === '') throw new Error('缺少项目 id')
    const formatRaw = asText(body.format)
    const format = (['premiere_xml', 'fcpxml', 'edl'].includes(formatRaw) ? formatRaw : 'premiere_xml') as NleFormat
    const project = await loadAipddCutProject(projectId)
    const timeline = fromAipddCutProject(project)
    const content = exportNle(timeline, format)
    return {
      ok: true,
      projectId,
      format,
      extension: NLE_EXTENSIONS[format],
      tracks: timeline.tracks.map(track => ({ kind: track.kind, clips: track.clips.length })),
      content,
    }
  }

  /**
   * 下载真实导出渲染的成品文件：documentId 必须通过 safeEditorId，文件名只允许同目录下的单层文件名。
   * @returns 绝对路径；非法或不存在时返回 null（由路由返回 404）。
   */
  aipddcutEditorExportFile(documentId: string, file: string): string | null {
    try {
      const safeDoc = safeEditorId(documentId)
      const name = file.trim()
      if (name === '' || name === '.' || name === '..' || /[\\/:*?"<>|\u0000-\u001f]/.test(name)) return null
      const root = join(editorRoot(), 'exports', safeDoc)
      const target = join(root, name)
      if (!target.startsWith(root + sep)) return null
      return target
    } catch {
      return null
    }
  }

  /**
   * 剪辑器预览用的本地媒体文件：只接受本机绝对路径且扩展名是视频/图片/音频；
   * 仅宿主所有者可访问的路由使用。越界或非媒体返回 null。
   */
  aipddcutEditorLocalMedia(path: string): string | null {
    const target = path.trim()
    if (target === '' || !isAbsolute(target)) return null
    if (!/\.(mp4|mov|m4v|webm|mkv|avi|flv|mp3|wav|m4a|aac|flac|ogg|opus|jpg|jpeg|png|webp|gif|bmp|avif)$/i.test(target)) return null
    if (/[\u0000-\u001f]/.test(target)) return null
    return target
  }

  async aipddcutEditorAction(body: Record<string, unknown>): Promise<Record<string, unknown>> {    const action = asText(body.action) || 'list'
    const documentId = asText(body.documentId)
    if (action === 'list') return { documents: await listEditorDocuments(20) }
    if (action === 'create') {
      const saved = await saveEditorDocument(normalizeEditorDocument(body.document === undefined ? body : body.document))
      return { ok: true, document: saved }
    }
    if (action === 'fromDraft') {
      const draftId = asText(body.draftId)
      if (draftId === '') throw new Error('缺少草稿 id')
      const converted = await editorDocumentFromDraft(draftId)
      const saved = await saveEditorDocument(normalizeEditorDocument(converted))
      return { ok: true, document: saved }
    }
    if (action === 'get') return { document: await loadEditorDocument(documentId) }
    if (action === 'separateAudio') {
      // 分离音频 / 人声分离：用本机 ffmpeg 生成新音频文件，并把新片段加到空闲音频轨（没有就新建）。
      // 原视频片段保持不变；新文档直接落盘，Agent 工具与面板读到同一份结果。
      const current = await loadEditorDocument(documentId)
      const clipId = asText(body.clipId)
      const source = current.clips.find(clip => clip.id === clipId)
      if (source === undefined) throw new Error(`片段 ${clipId || '（空）'} 不存在`)
      const mode = asText(body.mode) === 'vocal' ? 'vocal' : 'audio'
      const separated = await separateClipAudio(documentId, source, { mode })
      const planned = planSeparatedClips(current, clipId, separated.files)
      const saved = await saveEditorDocument(normalizeEditorDocument(planned.document, documentId))
      return {
        ok: true,
        document: saved,
        files: separated.files,
        engine: separated.engine,
        warnings: separated.warnings,
        created: { tracks: planned.tracks, clips: planned.clips },
      }
    }
    if (action === 'export') {
      const document = await loadEditorDocument(documentId)
      // 只在导出面板给出有限正数时透传画布尺寸；缺失或非法时由 exportEditorDraft 回退到文档尺寸。
      const width = typeof body.width === 'number' && Number.isFinite(body.width) && body.width > 0 ? body.width : undefined
      const height = typeof body.height === 'number' && Number.isFinite(body.height) && body.height > 0 ? body.height : undefined
      const result = await exportEditorDraft(document, {
        ...(asText(body.name) === '' ? {} : { name: asText(body.name) }),
        overwrite: body.overwrite === true,
        install: body.install !== false,
        ...(width === undefined ? {} : { width }),
        ...(height === undefined ? {} : { height }),
      })
      // 可选的真实文件渲染：format 为 mp4 / wav / fcpxml 时按设置生成可下载的成品文件。
      const formatRaw = asText(body.format)
      if (formatRaw === 'mp4' || formatRaw === 'wav' || formatRaw === 'fcpxml') {
        const codec: RenderCodec = asText(body.codec) === 'hevc' ? 'hevc' : 'h264'
        const quality: RenderQuality = asText(body.quality) === 'web' ? 'web' : 'high'
        const rendered = await renderEditorDocument(document, {
          format: formatRaw,
          codec,
          quality,
          ...(width === undefined ? {} : { width }),
          ...(height === undefined ? {} : { height }),
          includeAudio: body.includeAudio !== false,
          loudness: asText(body.loudness) || 'none',
          rangeOnly: body.rangeOnly === true,
          ...(asText(body.name) === '' ? {} : { name: asText(body.name) }),
        })
        return {
          ok: true,
          ...result,
          rendered: {
            format: rendered.format,
            file: rendered.outputPath,
            width: rendered.width,
            height: rendered.height,
            durationUs: rendered.durationUs,
            warnings: rendered.warnings,
          },
        }
      }
      return { ok: true, ...result }
    }
    const current = await loadEditorDocument(documentId)
    const asObject = (value: unknown): Record<string, unknown> =>
      value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
    const saved = action === 'save'
      ? await saveEditorDocument(normalizeEditorDocument(body.document === undefined ? body : body.document, documentId))
      : action === 'addClip'
        ? await saveEditorDocument(addEditorClip(current, asObject(body.clip)))
        : action === 'updateClip'
          ? await saveEditorDocument(updateEditorClip(current, asText(body.clipId), asObject(body.patch)))
          : action === 'removeClip'
            ? await saveEditorDocument(removeEditorClip(current, asText(body.clipId)))
            : action === 'splitClip'
              ? await saveEditorDocument(splitEditorClip(current, asText(body.clipId), Number(body.positionUs)))
              : (() => { throw new Error(`未知的剪辑动作：${action}`) })()
    return { ok: true, document: saved }
  }

  /**
   * 批量矩阵出片：同一模板/设置下，每个主题各起一条自动化。
   * 每条独立记录、独立 job，单条失败不影响其余；逐条串行启动避免同时压满本机。
   * @param body - `{ briefs: string[], mediaPaths?, templateId?, ... }`，其余字段同单条运行。
   */
  async batchAipddCutAutomation(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const briefs = (Array.isArray(body.briefs) ? body.briefs : [])
      .map(item => (typeof item === 'string' ? item.trim() : ''))
      .filter(item => item !== '')
      .slice(0, 50)
    if (briefs.length === 0) throw new Error('批量出片至少需要一个主题')
    const mediaPaths = body.mediaPaths
    const ids: string[] = []
    for (const brief of briefs) {
      const started = await this.startAipddCutAutomation({ ...body, brief, mediaPaths, plan: undefined })
      const id = asText(started.automationId)
      if (id !== '') ids.push(id)
    }
    return { count: ids.length, automationIds: ids }
  }

  /** 纯本地一键：模型规划分镜 → 组装草稿 → 安装到剪映 → 可选预览与拉起编辑器。 */
  async startAipddCutAutomation(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const input = normalizeAutomationInput(body, this.currentSettings())
    const id = newAutomationId()
    const record: AutomationRecordWithJob = createAutomationRecord(id, input)
    await saveAutomationRecord(record)
    const job = this.submit('', 'AI 剪映自动化', async (controls) => {
      const signal = controls.signal
      const update = async (patch: Partial<AutomationRecord>): Promise<void> => {
        Object.assign(record, patch, { updatedAt: new Date().toISOString() })
        try {
          await saveAutomationRecord(record)
        } catch {
          // 记录写入失败不应中断已经开始的草稿生成。
        }
      }
      const note = async (line: string): Promise<void> => {
        record.log = [...record.log.slice(-100), line]
        controls.log(line)
        await update({})
      }
      try {
        // 取消传播：每个阶段边界都检查 signal，取消后不再提交新产物。
        signal.throwIfAborted()
        controls.progress(0, 4, '规划分镜')
        await update({ phase: 'planning' })
        const plan = body.plan !== undefined && body.plan !== null
          ? await (async () => {
            const probed = await probeAutomationAssets(input.mediaPaths, signal)
            const describe = this.assetDescriber()
            // 采用已生成方案时同样理解素材，素材才能按语义分配。
            const described = describe === undefined
              ? []
              : await (async () => {
                const rows: Array<{ index: number; text: string }> = []
                for (const [position, asset] of probed.assets.entries()) {
                  signal.throwIfAborted()
                  if (asset.kind !== 'image' && asset.kind !== 'video') continue
                  try {
                    const description = (await describe(asset, signal)).trim()
                    if (description !== '') rows.push({ index: position + 1, text: description.slice(0, 300) })
                  } catch (error) {
                    signal.throwIfAborted()
                    probed.warnings.push(`${asset.name} 内容理解失败：${error instanceof Error ? error.message : String(error)}`)
                  }
                }
                return rows
              })()
            const adopted = normalizePlan(body.plan, input, probed.assets, undefined, described)
            return { ...adopted, warnings: [...probed.warnings, ...adopted.warnings] }
          })()
          : await planAutomation(this.llm, input, signal, { describeAssets: this.assetDescriber() })
        signal.throwIfAborted()
        await update({ plan, phase: 'assembling' })
        controls.progress(1, 4, '生成草稿')
        const built = await buildAutomationDraft(plan, input, signal)
        // 草稿已落盘即为提交点：先记账再检查取消，恢复时才能跳过已提交步骤。
        await update({
          projectId: built.projectId,
          draftDir: built.draft.draftDir,
          installed: built.draft.installed ?? null,
          installError: built.draft.installError ?? '',
          warnings: [...plan.warnings, ...built.warnings],
        })
        await note(built.draft.installed !== null
          ? `草稿已安装：${built.draft.installed.draftDir}`
          : `草稿已保存：${built.draft.draftDir}`)
        signal.throwIfAborted()
        if (input.generatePreview) {
          await update({ phase: 'preview' })
          controls.progress(2, 4, '渲染预览')
          const preview = await renderAutomationPreview(plan, join(automationRoot(), id), signal)
          if (preview.skipped !== null) await note(preview.skipped)
          if (preview.warnings.length > 0) await update({ warnings: [...record.warnings, ...preview.warnings] })
          if (preview.path !== '') await update({ previewPath: preview.path })
          signal.throwIfAborted()
          // 预览回看自评：只在配置了视觉模型时进行，失败只记警告。
          if (preview.path !== '' && this.currentSettings().visionSelection?.model) {
            try {
              const review = await reviewAutomationPreview(this.llm, preview.path, plan, signal)
              for (const line of review) await note(`审片建议：${line}`)
            } catch (error) {
              if (signal.aborted) throw error
              await note(`审片自评失败：${error instanceof Error ? error.message : String(error)}`)
            }
          }
        }
        let editorLaunch: DetectedEditor | null = null
        if (input.openEditor) {
          signal.throwIfAborted()
          await update({ phase: 'launching' })
          controls.progress(3, 4, '打开剪映')
          try {
            editorLaunch = await openAutomationEditor(input.editor, undefined, signal)
          } catch (error) {
            // 取消不是拉起失败：交给外层统一落 cancelled。
            if (signal.aborted) throw error
            await note(error instanceof Error ? error.message : String(error))
          }
        }
        signal.throwIfAborted()
        await update({ status: 'done', phase: 'done', editorLaunch, progress: { done: 4, total: 4, label: '完成' } })
        return { automationId: id }
      } catch (error) {
        const cancelled = signal.aborted
        await update({
          status: cancelled ? 'cancelled' : 'failed',
          phase: cancelled ? 'cancelled' : 'failed',
          error: cancelled ? AUTOMATION_CANCELLED_ERROR : error instanceof Error ? error.message : String(error),
        })
        throw error
      }
    })
    // 记录与后台任务的关联：取消接口（POST /api/drama/aipddcut/automation/cancel）据此停止 job，
    // 记录的终态也从这条关联派生。
    const jobId = asText((job as { id?: unknown }).id)
    if (jobId) {
      record.jobId = jobId
      Object.assign(record, applyJobTerminal(record, this.jobSnapshotOf(jobId)))
      try {
        await saveAutomationRecord(record)
      } catch {
        // 记录写入失败不应让已经开始的任务失败；此时取消接口会报「没有关联的后台任务」。
      }
    }
    return { job, automationId: id }
  }

  /**
   * Cancel one running AI 剪映 automation: stop its backend job, then record it as cancelled.
   * A record without a linked job (or a job that already settled) fails with an explicit
   * reason instead of reporting a cancellation that did not stop anything.
   * @param id - automation record id.
   * @returns the cancelled record and the registry's kill acknowledgement.
   */
  async cancelAipddCutAutomation(id: string): Promise<Record<string, unknown>> {
    const loaded = await loadAutomationRecord(id) as AutomationRecordWithJob
    // 先把记录对齐到 job 已报告的终态，避免对已完成的任务重复取消。
    const record = await this.alignRecordFromJob(loaded)
    const jobId = (record.jobId ?? '').trim()
    if (!jobId) throw new Error(`自动化 ${id} 没有关联的后台任务，无法取消`)
    const jobs = this.jobs
    if (jobs === null) throw new Error('后台任务不可用：当前宿主未加载任务管理服务（ctx.jobs）')
    const job = (() => {
      try {
        return jobs.get(jobId as Parameters<JobStarter['get']>[0])
      } catch {
        throw new Error(`自动化 ${id} 的后台任务 ${jobId} 已不存在，无法取消`)
      }
    })()
    if (job.status !== 'running') throw new Error(`自动化 ${id} 的后台任务 ${jobId} 状态为 ${job.status}，无法再次取消`)
    if (record.status !== 'running') {
      throw new Error(`自动化 ${id} 已${record.status === 'cancelled' ? '取消' : '结束'}，无需取消`)
    }
    const cancel = jobs.kill(jobId as Parameters<JobStarter['kill']>[0], undefined, '用户取消')
    // kill 是终态的权威：job 结算为 killed，记录同步落 cancelled，不再产生新产物。
    Object.assign(record, {
      status: 'cancelled',
      phase: 'cancelled',
      error: AUTOMATION_CANCELLED_ERROR,
      updatedAt: new Date().toISOString(),
    })
    try {
      await saveAutomationRecord(record)
    } catch {
      // 任务已被停止；记录写入失败不影响本次取消结果。
    }
    return { automation: record, cancel }
  }

  async aipddcutAutomation(id: string): Promise<AutomationRecord> {
    return this.alignRecordFromJob(await loadAutomationRecord(id))
  }

  /** Recent automation records, newest first; the panel offers recovery on failed/cancelled ones. */
  async recentAipddCutAutomations(limit = 10): Promise<AutomationRecord[]> {
    const records = await listRecentAutomationRecords(limit)
    return Promise.all(records.map(record => this.alignRecordFromJob(record)))
  }

  /**
   * Resume one unfinished automation as a new background job. The job id is
   * recorded before the recovery work starts, so the same cancel endpoint can
   * still stop it.
   * @param id - automation record id.
   * @returns the new job and the resumed record id.
   */
  async resumeAipddCutAutomation(id: string): Promise<Record<string, unknown>> {
    // 恢复入口同样先从 job 对齐终态：已完成的任务不再被误恢复，取消的任务按实际进度跳过已提交步骤。
    const existing = await this.alignRecordFromJob(await loadAutomationRecord(id))
    if (existing.status === 'running') throw new Error(`自动化任务 ${id} 仍在运行；请等待结束，或先取消再恢复`)
    if (existing.status === 'done') throw new Error(`自动化任务 ${id} 已完成，无需恢复`)
    let release = (): void => {}
    const ready = new Promise<void>((resolve) => { release = resolve })
    const job = this.submit('', '恢复 AI 剪映自动化', async (controls) => {
      await ready
      return resumeAutomation(id, { llm: this.llm, signal: controls.signal, describeAssets: this.assetDescriber() })
    })
    const jobId = asText((job as { id?: unknown }).id)
    if (jobId) {
      try {
        const record = await loadAutomationRecord(id)
        record.jobId = jobId
        Object.assign(record, applyJobTerminal(record, this.jobSnapshotOf(jobId)))
        await saveAutomationRecord(record)
      } catch {
        // 记录写入失败不应阻止恢复；此时取消接口可能找不到本次任务。
      }
    }
    release()
    return { job, automationId: id }
  }

  async aipddcutAutomations(): Promise<AutomationRecord[]> {
    const records = await listAutomationRecords(20)
    return Promise.all(records.map(record => this.alignRecordFromJob(record)))
  }

  async aipddcutAutomationPreview(id: string): Promise<string> {
    return previewFileOf(id)
  }

  async openAipddCutEditor(editor: string): Promise<DetectedEditor> {
    return openAutomationEditor(editor === 'jianying' || editor === 'capcut' ? editor : 'auto')
  }

  /** 精选模板案例短片的包内相对路径；自建或未知模板没有随包短片。 */
  aipddcutTemplatePreviewRelative(id: string): string | null {
    return featuredTemplatePreviewRelative(id)
  }

  /**
   * Everything the AI 剪映自动化 workspace renders in one request.
   * 三个区块各自容错：草稿、预设、自建模板任一失败只让该区块为空并给出提示，
   * 精选模板与其余区块照常返回，接口本身仍为 200。
   */
  async aipddcutLibrary(): Promise<Record<string, unknown>> {
    const [drafts, presets, customTemplates, trashed] = await Promise.allSettled([
      listDrafts(),
      listPresets(),
      listCustomTemplates(),
      listTrashedDrafts(),
    ])
    const errors: Record<string, string> = {}
    if (drafts.status === 'rejected') errors.drafts = libraryErrorText('草稿库', drafts.reason)
    if (presets.status === 'rejected') errors.presets = libraryErrorText('预设库', presets.reason)
    if (customTemplates.status === 'rejected') errors.customTemplates = libraryErrorText('我的模板', customTemplates.reason)
    if (trashed.status === 'rejected') errors.trashed = libraryErrorText('最近删除', trashed.reason)
    return {
      templates: listTemplates(),
      customTemplates: customTemplates.status === 'fulfilled' ? customTemplates.value : [],
      presets: presets.status === 'fulfilled' ? presets.value : [],
      drafts: drafts.status === 'fulfilled' ? drafts.value : [],
      trashed: trashed.status === 'fulfilled' ? trashed.value : [],
      errors,
    }
  }

  /** 「我的模板」增删改：自建口播/图文/混剪制作配方，独立于精选模板与自动化模板 id 表。 */
  async aipddcutTemplateAction(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const action = asText(body.action)
    if (action === 'create') {
      return {
        ok: true,
        template: await createCustomTemplate({
          name: asText(body.name) || undefined,
          type: asText(body.type) || undefined,
          brief: asText(body.brief) || undefined,
          aspect: asText(body.aspect) || undefined,
          targetDurationSec: body.targetDurationSec === undefined ? undefined : Number(body.targetDurationSec),
          mediaHint: asText(body.mediaHint) || undefined,
          coverPath: asText(body.coverPath) || undefined,
          coverKind: asText(body.coverKind) || undefined,
          sections: body.sections === undefined ? undefined : body.sections,
        }),
      }
    }
    if (action === 'delete') {
      return { ...await deleteCustomTemplate(asText(body.id)) }
    }
    if (action === 'rename') {
      return { ok: true, template: await renameCustomTemplate(asText(body.id), asText(body.name)) }
    }
    if (action === 'ai-plan') {
      return { ok: true, draft: await this.planTemplateWithAi(body) }
    }
    throw new Error('不支持的模板操作：只支持 create、ai-plan、delete、rename')
  }

  /**
   * AI 创建模板：按用户描述生成「我的模板」草稿（不落盘，用户确认后再 create）。
   *
   * 文本模型由用户自选（`model`），留空走创作默认/全局默认；输出必须是 JSON，
   * 校验失败把错误回喂模型重试，最多两次。
   */
  private async planTemplateWithAi(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const request = asText(body.request)
    if (!request) throw new Error('请描述想要的模板，例如「30 秒竖屏口播，节奏快，带封面」')
    const model = asText(body.model)
    const system = [
      '你是短视频模板设计师。根据用户需求输出一个 JSON 对象，不要解释。',
      '字段：{"name":"模板名","type":"voiceover|storyboard|montage","aspect":"9:16|16:9|1:1|4:3|3:4|4:5|21:9",',
      ' "targetDurationSec":5-1800,"brief":"给生成模型看的制作说明，写清镜头结构、节奏、字幕与配乐要点",',
      ' "mediaHint":"建议的素材形态"}',
      'type 含义：voiceover=口播，storyboard=图文，montage=混剪。',
    ].join('\n')
    let lastError = ''
    // 用户自选的文本模型：`provider/model` 或纯模型 id，从模型网关里解析。
    const selection = model ? parseModelSelection(model) : undefined
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const user = attempt === 0 ? request : `${request}\n\n上一次输出无效（${lastError}）。请重新输出完整 JSON。`
      const reply = await this.llm.complete({
        system,
        user,
        maxTokens: 3000,
        purpose: 'plan',
        ...(selection ? { selection } : {}),
      })
      try {
        const { parseJsonReply } = await import('../llm.js')
        const parsed = parseJsonReply(reply)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('需要 JSON 对象')
        const draft = parsed as Record<string, unknown>
        const type = asText(draft.type)
        if (!['voiceover', 'storyboard', 'montage'].includes(type)) throw new Error('type 必须是 voiceover / storyboard / montage')
        const aspect = asText(draft.aspect)
        if (!['9:16', '16:9', '1:1', '4:3', '3:4', '4:5', '21:9'].includes(aspect)) throw new Error('aspect 不受支持')
        const duration = Math.round(Number(draft.targetDurationSec))
        if (!Number.isFinite(duration) || duration < 5 || duration > 1800) throw new Error('targetDurationSec 必须在 5-1800')
        const name = asText(draft.name).slice(0, 80)
        if (!name) throw new Error('缺少 name')
        return {
          name,
          type,
          aspect,
          targetDurationSec: duration,
          brief: asText(draft.brief).slice(0, 8000),
          mediaHint: asText(draft.mediaHint).slice(0, 200),
        }
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
      }
    }
    throw new Error(`AI 模板草稿生成失败：模型输出无法校验。${lastError}`)
  }

  aipddcutDraftCover(id: string): string {
    return draftCoverFile(id)
  }

  /** 自建模板封面的本机文件；没有封面返回 null。 */
  async aipddcutTemplateCover(id: string): Promise<{ file: string; kind: 'video' | 'image' } | null> {
    return customTemplateCoverFile(id)
  }

  async aipddcutDraftAction(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const action = asText(body.action) as DraftActionInput['action']
    if (!['rename', 'duplicate', 'delete', 'install', 'import', 'reveal', 'trash', 'restore', 'purge'].includes(action)) throw new Error('不支持的草稿操作')
    const editorValue = asText(body.editor)
    const result = await runDraftAction({
      action,
      id: asText(body.id) || asText(body.draftId),
      name: asText(body.name),
      sourceDir: asText(body.sourceDir),
      editor: editorValue === 'jianying' || editorValue === 'capcut' ? editorValue : 'auto',
      overwrite: body.overwrite === true,
    })
    return result as unknown as Record<string, unknown>
  }

  async aipddcutPresetAction(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const action = asText(body.action)
    if (action === 'create_from_automation') {
      // 面板列的是自动化记录：先从关联 job 对齐终态，再要求记录里已有 AIPDDCut 项目。
      const automationId = asText(body.automationId)
      if (automationId === '') throw new Error('缺少自动化记录 id：请先选择一条 AI 剪映生成记录')
      const record = await this.alignRecordFromJob(await loadAutomationRecord(automationId))
      const projectId = (record.projectId || '').trim()
      if (projectId === '') {
        throw new Error('这次生成还没有可提取的项目，请等草稿生成完成后再保存为预设')
      }
      return {
        ok: true,
        preset: await createPresetFromProject({
          projectId,
          name: asText(body.name) || undefined,
          category: asText(body.category) || undefined,
        }),
      }
    }
    if (action === 'create') {
      const projectId = asText(body.projectId).trim()
      if (projectId === '') {
        throw new Error('缺少 AIPDDCut 项目 id：预设只能从 AI 剪映生成的项目提取，请改用「从生成记录创建预设」')
      }
      return {
        ok: true,
        preset: await createPresetFromProject({
          projectId,
          name: asText(body.name) || undefined,
          description: asText(body.description) || undefined,
          category: asText(body.category) || undefined,
          startMs: body.startMs === undefined ? undefined : Number(body.startMs),
          endMs: body.endMs === undefined ? undefined : Number(body.endMs),
        }),
      }
    }
    if (action === 'apply') {
      const raw = typeof body.replacements === 'object' && body.replacements !== null && !Array.isArray(body.replacements)
        ? body.replacements as Record<string, unknown>
        : {}
      const replacements = Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, asText(value)]))
      return {
        ok: true,
        ...await applyPreset({
          presetId: asText(body.presetId),
          projectId: asText(body.projectId) || undefined,
          projectName: asText(body.projectName) || undefined,
          targetStartMs: body.targetStartMs === undefined ? undefined : Number(body.targetStartMs),
          replacements,
        }),
      }
    }
    if (action === 'apply_draft') {
      const raw = typeof body.replacements === 'object' && body.replacements !== null && !Array.isArray(body.replacements)
        ? body.replacements as Record<string, unknown>
        : {}
      const replacements = Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, asText(value)]))
      const applied = await applyPreset({
        presetId: asText(body.presetId),
        projectName: asText(body.projectName) || undefined,
        targetStartMs: body.targetStartMs === undefined ? undefined : Number(body.targetStartMs),
        replacements,
      })
      const project = await loadAipddCutProject(applied.projectId)
      const editorValue = asText(body.editor)
      const stamp = new Date().toISOString().slice(5, 19).replace(/[-:T]/g, '-')
      const draft = await saveProjectDraft(project, {
        name: asText(body.draftName) || `${applied.presetName} ${stamp}`,
        install: body.install !== false,
        editor: editorValue === 'jianying' || editorValue === 'capcut' ? editorValue : 'auto',
        overwrite: body.overwrite === true,
      })
      return { ok: true, ...applied, draft }
    }
    if (action === 'delete') return { ...await deletePreset(asText(body.presetId)) }
    if (action === 'rename') {
      return {
        ok: true,
        preset: await renamePreset(asText(body.presetId), asText(body.name), asText(body.description) || undefined),
      }
    }
    throw new Error('不支持的预设操作')
  }

  /** Bridge handed to the model-facing aipddcut tools. */
  aipddcutToolBridge(): AipddCutToolBridge {
    return {
      llm: this.llm,
      aspectRatio: () => this.currentSettings().aspectRatio,
      describeAssets: this.assetDescriber(),
    }
  }
}
