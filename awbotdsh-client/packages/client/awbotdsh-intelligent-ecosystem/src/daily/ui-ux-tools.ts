/**
 * UI/UX 设计知识库的 Agent 工具面：检索随包内置的 UI/UX Pro Max 数据，
 * 为编程卡片与原型设计生成一致的风格、色板、字体、UX 规则和 design tokens。
 */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import {
  uiUxCatalog,
  uiUxDesignSystem,
  uiUxGuidance,
  uiUxReference,
  uiUxSearch,
} from './ui-ux.ts'

const output = {
  schema: { type: 'json' as const },
  render: (_args: unknown, value: unknown) => [{
    type: 'text' as const,
    text: JSON.stringify(value).replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character),
  }],
}

function jsonValue (value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

function text (value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function uiUxTools (): ToolDefinition[] {
  return [
    defineTool({
      name: 'daily_ui_ux',
      description: 'Query the bundled UI/UX Pro Max design knowledge base (styles, palettes, font pairings, landing patterns, UX guidelines, charts, icons, motion, google fonts and stack-specific rules) to build polished UI and prototypes. 中文：检索随插件内置的 UI/UX Pro Max 设计知识库（风格、配色、字体配对、页面模式、UX 规则、图表/图标/动效、字体与技术栈约束），用于生成美观的界面、代码与原型；action=design_system 返回完整设计系统与 CSS design tokens，action=guidance 返回可直接注入代码/原型生成的精简设计约束，action=search 按领域检索（domain 可用 style/color/typography/product/ux/landing/chart/icons/gsap/react/web/google-fonts/reasoning，或传 stack 查 react/vue/flutter/html-tailwind 等技术栈），action=reference 检索快速参考与专业规则，action=catalog 查看数据规模。',
      parameters: {
        action: { type: 'string' as const, enum: ['search', 'design_system', 'guidance', 'reference', 'catalog'], required: true, description: 'search 检索单领域；design_system 生成设计系统；guidance 生成注入提示；reference 查参考规则；catalog 看数据目录。' },
        query: { type: 'string' as const, description: '设计需求/产品描述，支持中英文，例如「茶叶电商管理后台仪表盘」「SaaS landing page」。' },
        domain: { type: 'string' as const, description: 'search 时可指定领域：style/color/typography/product/ux/landing/chart/icons/gsap/react/web/google-fonts/reasoning。' },
        stack: { type: 'string' as const, description: '可选技术栈：react/vue/nextjs/flutter/swiftui/jetpack-compose/html-tailwind/shadcn/threejs 等。' },
        projectName: { type: 'string' as const, description: '项目或原型名称，用于设计系统标题与上下文。' },
        density: { type: 'number' as const, description: '可选信息密度 1-10；后台/仪表盘通常 8，展示型页面 3-5。' },
        maxResults: { type: 'number' as const, description: '可选返回条数 1-20，默认 3。' },
      },
      output,
      deferLoading: true,
      execute: (args: Record<string, unknown>) => {
        const action = text(args.action)
        const query = text(args.query)
        const ok = (value: unknown) => Promise.resolve(jsonValue(value))
        if (action === 'catalog') return ok(uiUxCatalog())
        if (action === 'search') {
          if (query.length === 0) throw new Error('检索需要 query（设计需求或关键词）')
          return ok(uiUxSearch(query, {
            ...(text(args.domain) ? { domain: text(args.domain) } : {}),
            ...(text(args.stack) ? { stack: text(args.stack) } : {}),
            ...(typeof args.maxResults === 'number' ? { maxResults: args.maxResults } : {}),
          }))
        }
        if (action === 'reference') {
          if (query.length === 0) throw new Error('检索参考规则需要 query')
          return ok({ query, results: uiUxReference(query, typeof args.maxResults === 'number' ? args.maxResults : 3) })
        }
        const designQuery = query || text(args.projectName) || 'modern web application'
        if (action === 'design_system') {
          return ok(uiUxDesignSystem(designQuery, {
            ...(text(args.projectName) ? { projectName: text(args.projectName) } : {}),
            ...(typeof args.density === 'number' ? { density: args.density } : {}),
          }))
        }
        if (action === 'guidance') {
          return ok({
            query: designQuery,
            guidance: uiUxGuidance(designQuery, {
              ...(text(args.projectName) ? { projectName: text(args.projectName) } : {}),
              ...(text(args.stack) ? { stack: text(args.stack) } : {}),
              ...(typeof args.density === 'number' ? { density: args.density } : {}),
            }),
          })
        }
        throw new Error(`未知 action：${action}`)
      },
    }),
  ]
}
