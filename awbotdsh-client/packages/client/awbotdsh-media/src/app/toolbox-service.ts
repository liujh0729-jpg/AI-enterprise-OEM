import type { DramaToolbox } from '../toolbox/service.js'
import { AppService } from './deps.js'

/** Tools 上下文（本机工具箱分支）：目录、模型、任务与上传。 */
export class ToolboxService extends AppService {
  toolboxCatalog(): ReturnType<DramaToolbox['catalog']> {
    return this.toolbox.catalog()
  }

  toolboxModels(): ReturnType<DramaToolbox['models']> {
    return this.toolbox.models()
  }

  toolboxTasks(projectId?: string): Record<string, unknown> {
    return { tasks: this.toolbox.list(projectId) }
  }

  toolboxTask(id: string): Record<string, unknown> {
    const task = this.toolbox.get(id)
    if (task === undefined) throw new Error(`工具任务 ${id} 不存在`)
    return { task }
  }

  toolboxSubmit(projectId: string, kind: unknown, input: unknown): Record<string, unknown> {
    return { task: this.toolbox.submit(projectId, kind, input) }
  }

  toolboxCancel(id: string): Record<string, unknown> {
    const task = this.toolbox.cancel(id)
    if (task === undefined) throw new Error(`工具任务 ${id} 不存在`)
    return { task }
  }

  toolboxUpload(req: Parameters<DramaToolbox['upload']>[0], projectId: string, name: string): ReturnType<DramaToolbox['upload']> {
    return this.toolbox.upload(req, projectId, name)
  }

  toolboxImport(projectId: string, localPath: string): ReturnType<DramaToolbox['importFile']> {
    return this.toolbox.importFile(projectId, localPath)
  }

  toolboxRunNow(projectId: string, kind: unknown, input: unknown, signal?: AbortSignal, owner?: string): Promise<unknown> {
    return this.toolbox.runNow(projectId, kind, input, signal, owner)
  }

  async dispose(): Promise<void> {
    await this.toolbox.dispose()
  }
}
