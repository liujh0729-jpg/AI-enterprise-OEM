/**
 * 创作工具箱服务：列出工具目录与可用性，按种类调用已接入的执行器。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/creations/toolbox/service
 */
import type { CreationService } from '../service.ts'
import { TEXT_TOOL_EXECUTORS, type TextToolExecutor, type ToolboxResult } from './text-tools.ts'
import { TOOL_GROUPS, TOOLS, TOOL_NAV, isToolKind, toolByKind, type ToolDef, type ToolKind } from './spec.ts'

export interface ToolboxCatalogItem extends ToolDef {
  /** 是否已接入执行器。 */
  available: boolean
}

export interface ToolboxCatalog {
  tools: ToolboxCatalogItem[]
  groups: typeof TOOL_GROUPS
  nav: typeof TOOL_NAV
}

/** 工具执行器表：目前为文本类工具；后续批次按模型类别追加。 */
function executorOf (kind: ToolKind): TextToolExecutor | undefined {
  return TEXT_TOOL_EXECUTORS[kind]
}

export class CreationToolbox {
  constructor (private readonly creation: CreationService) {}

  /** 工具目录：全部工具定义 + 是否已接入执行器 + 字段描述。 */
  catalog (): ToolboxCatalog {
    return {
      tools: TOOLS.map(tool => ({ ...tool, available: executorOf(tool.kind) !== undefined })),
      groups: TOOL_GROUPS,
      nav: TOOL_NAV,
    }
  }

  /** 读取单个工具定义与可用性。 */
  get (kindInput: unknown): ToolboxCatalogItem {
    if (!isToolKind(kindInput)) throw new Error(`未知工具：${String(kindInput)}`)
    const tool = toolByKind(kindInput)
    return { ...tool, available: executorOf(tool.kind) !== undefined }
  }

  /**
   * 运行一个工具。
   * @param kindInput - 工具种类。
   * @param input - 工具表单参数。
   * @returns 工具结果（主文本、格式与附加产物）。
   */
  async run (kindInput: unknown, input: Record<string, unknown> = {}): Promise<ToolboxResult> {
    if (!isToolKind(kindInput)) throw new Error(`未知工具：${String(kindInput)}`)
    const kind = kindInput
    const tool = toolByKind(kind)
    const executor = executorOf(kind)
    if (!executor) throw new Error(`工具「${tool.title}」尚未接入执行器`)
    let llm
    try {
      llm = this.creation.llm()
    } catch {
      llm = undefined
    }
    if (!llm) throw new Error('尚未接入宿主模型网关：请在宿主设置里配置默认文本模型后重试')
    return executor(input, { llm })
  }
}
