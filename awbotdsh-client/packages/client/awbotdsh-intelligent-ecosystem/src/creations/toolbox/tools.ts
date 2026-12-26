/**
 * 创作工具箱的 Agent 工具面（延迟加载）：查看目录、运行一个工具。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/creations/toolbox/tools
 */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { CreationService } from '../service.ts'
import { CreationToolbox } from './service.ts'

function jsonValue (value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

const output = {
  schema: { type: 'json' as const },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }],
}

function recordOf (value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** 创作工具箱工具定义。 */
export function creationToolboxTools (service: CreationService): ToolDefinition[] {
  return [
    defineTool({
      name: 'daily_creation_toolbox_catalog',
      description: '列出创作域原生工具箱的全部工具（种类、标题、说明、字段与是否已接入执行器）。' +
        ' 英文：List all native creation toolbox tools with kind, title, description, fields and availability.',
      parameters: {},
      output,
      deferLoading: true,
      execute: () => Promise.resolve(jsonValue(new CreationToolbox(service).catalog())),
    }),
    defineTool({
      name: 'daily_creation_toolbox_run',
      description: '运行一个创作域原生工具箱工具（如 short-video-plan、oral-script、media-copywrite、article-video、novel-evaluate、publish-review），' +
        '通过宿主模型网关生成结果。英文：Run a native creation toolbox tool through the host model gateway.',
      parameters: {
        kind: { type: 'string' as const, required: true, description: '工具种类，如 oral-script / short-video-plan / media-copywrite / article-video / novel-evaluate / publish-review。' },
        topic: { type: 'string' as const, description: '主题或素材文本。' },
        requirement: { type: 'string' as const, description: '可选额外要求（风格、篇幅、受众等）。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await new CreationToolbox(service).run(args.kind, recordOf(args))),
    }),
  ]
}
