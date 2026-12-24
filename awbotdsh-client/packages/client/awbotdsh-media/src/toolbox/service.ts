import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage } from 'node:http'
import type { DramaSettings } from '../types.js'
import type { LlmRunner } from '../llm.js'
import { createProject, loadProject } from '../store.js'
import { optionalMediaGateway } from '../media/gateway.js'
import { TOOL_GROUPS, TOOL_NAV, TOOLS, TOOLS_WORKSPACE_ID, toolByKind, isToolKind } from './spec.js'
import { EXECUTORS } from './registry.js'
import { createToolRun } from './run.js'
import { toolboxModels } from '../models/model-catalog.js'
import type { ToolTaskManager } from './tasks.js'
import { saveUpload, importLocalFile } from './assets.js'
import { ensureCloudAssets, syncToolArtifacts } from '../library/artifact-sync.js'
import { toolboxProvenanceOf } from './artifact-provenance.js'

const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024

/** Read-only catalog the native tools page renders. */
export interface ToolboxCatalog {
  readonly tools: Array<Record<string, unknown>>
  readonly groups: typeof TOOL_GROUPS
  readonly nav: typeof TOOL_NAV
}

/**
 * Native toolbox facade: validates submissions, creates one run per task,
 * and reports the DSH model catalogs the page needs.
 */
export class DramaToolbox {
  constructor(
    private readonly ctx: Context,
    private readonly workspaceDir: () => string,
    private readonly getSettings: () => DramaSettings,
    private readonly llm: LlmRunner,
    private readonly tasks: ToolTaskManager,
  ) {}

  catalog(): ToolboxCatalog {
    return {
      tools: TOOLS.map(tool => ({
        ...tool,
        available: EXECUTORS[tool.kind] !== undefined,
        fields: EXECUTORS[tool.kind]?.fields ?? [],
      })),
      groups: TOOL_GROUPS,
      nav: TOOL_NAV,
    }
  }

  models(): ReturnType<typeof toolboxModels> {
    // 创作设置里的分类默认先于宿主默认预选工具模型；没有设置时按目录/平台默认。
    return toolboxModels(this.ctx, this.getSettings())
  }

  list(projectId?: string): ReturnType<ToolTaskManager['list']> {
    return this.tasks.list(projectId)
  }

  get(id: string): ReturnType<ToolTaskManager['get']> {
    return this.tasks.get(id)
  }

  cancel(id: string): ReturnType<ToolTaskManager['cancel']> {
    return this.tasks.cancel(id)
  }

  submit(projectId: string, kind: unknown, input: unknown, owner?: string): ReturnType<ToolTaskManager['start']> {
    if (!projectId.trim()) throw new Error('请先选择项目')
    if (!isToolKind(kind)) throw new Error(`未知工具：${String(kind)}`)
    const executor = EXECUTORS[kind]
    if (executor === undefined) throw new Error(`工具「${toolByKind(kind).titleKey}」尚未接入原生执行器`)
    const payload = input !== null && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {}
    const workspace = this.workspaceDir()
    const media = optionalMediaGateway(this.ctx)
    const settings = this.getSettings()
    return this.tasks.start(projectId, kind, toolByKind(kind).taskTypes[0] ?? kind, payload, owner, async (_task, controls) => {
      await this.ensureProject(projectId)
      // 生成类工具产出媒体，要同步云端时先确认就绪，避免跑完才失败。
      if (settings.artifactSync.cloud) await ensureCloudAssets(this.ctx)
      const run = createToolRun({
        ctx: this.ctx,
        workspaceDir: workspace,
        projectId,
        settings,
        llm: this.llm,
        ...(media === undefined ? {} : { media }),
        signal: controls.signal,
        progress: (done, total, label) => { controls.progress(done, total, label) },
        log: (line) => { controls.log(line) },
      })
      const result = await executor.run(payload, run)
      // 产物来源用本任务身份与本次实际模型：工具箱、画布、Agent 共用同一个产物库。
      const provenance = toolboxProvenanceOf({
        jobId: controls.jobId,
        model: run.resolvedModels[0] ?? '',
        prompt: typeof payload.prompt === 'string' ? payload.prompt : '',
        params: payload,
      })
      const sync = await syncToolArtifacts(this.ctx, {
        workspaceDir: workspace,
        projectId,
        settings,
        result,
        ...(provenance === undefined ? {} : { provenance }),
      })
      // 本次运行实际解析出的模型随任务保留，工具结果裁剪时回填为 resolvedModel。
      const base = result && typeof result === 'object' && !Array.isArray(result)
        ? result as Record<string, unknown>
        : { result }
      const resolvedModels = [...run.resolvedModels]
      if (sync.length === 0) return { ...base, resolvedModels }
      return { ...base, artifactSync: sync, resolvedModels }
    })
  }

  async upload(req: IncomingMessage, projectId: string, name: string): ReturnType<typeof saveUpload> {
    if (!projectId.trim()) throw new Error('请先选择项目')
    await this.ensureProject(projectId)
    return saveUpload(req, this.workspaceDir(), projectId, name, MAX_UPLOAD_BYTES)
  }

  async importFile(projectId: string, localPath: string): ReturnType<typeof importLocalFile> {
    await this.ensureProject(projectId)
    return importLocalFile(this.workspaceDir(), projectId, localPath)
  }

  /** Tools can run without a canvas project; their hidden workspace is created on first use. */
  private async ensureProject(projectId: string): Promise<void> {
    if (projectId !== TOOLS_WORKSPACE_ID) {
      await loadProject(this.workspaceDir(), projectId)
      return
    }
    try {
      await loadProject(this.workspaceDir(), projectId)
    } catch {
      await createProject(this.workspaceDir(), {
        id: TOOLS_WORKSPACE_ID,
        title: '工具空间',
        source: '',
        aspectRatio: '9:16',
        targetEpisodes: 12,
        targetBeats: 18,
      })
    }
  }

  async runNow(projectId: string, kind: unknown, input: unknown, signal?: AbortSignal, owner?: string): Promise<unknown> {
    const task = this.submit(projectId, kind, input, owner)
    const done = await this.tasks.wait(task.id, signal)
    if (done.status !== 'done') throw new Error(done.error || `工具任务${done.status}`)
    return done.result
  }

  async dispose(): Promise<void> {
    await this.tasks.dispose()
  }
}
