/**
 * AI 设计原型：把「需求描述 + 当前页面结构 + 选中元素」交给模型，模型只返回一组
 * 原型操作（addNode / updateNode / removeNode / addPage / renamePage 等），
 * 由调用方走既有的 revision 保护提交到画布。模型不直接改文档。
 */
import type { LlmRunner } from '../../llm.ts'
import { craftRulesFor, getDesignSystem, getDesignTemplate, listDesignSkills } from './library.ts'
import { nodeIds, walkNodes } from './validate.ts'
import { PROTOTYPE_LIMITS, PrototypeError, type PrototypeDoc, type PrototypeOp } from './types.ts'
import { uiUxGuidance } from '../ui-ux.ts'

export interface DesignContextLimits {
  design?: number
  tokens?: number
  template?: number
  craft?: number
}

export interface DesignTurnInput {
  prompt: string
  pageId?: string
  selectedNodeId?: string
}

export interface DesignTurnResult {
  reply: string
  ops: PrototypeOp[]
}

const SYSTEM = [
  '你是原型设计助手，负责直接修改一个可交互原型（HTML 画布）。',
  '文档模型：pages[] 每页有 id、name、width、height、nodes[]；',
  'node 字段：id、type（rect|shape|text|image|input|line|table|panel|group|frame|hotspot）、name、x、y、w、h、',
  'rotation、opacity、hidden、style{fill,stroke,strokeWidth,radius}、',
  'textStyle{fontFamily,fontSize,fontWeight,italic,underline,color,align,verticalAlign,lineHeight}、text、note、',
  'interactions[]（event → cases[] → actions[]，动作：navigate/openLink/show/hide/toggle/setPanelState/setText/moveBy/setVariable）。',
  '只能输出 JSON 对象：{"reply":"给用户看的一句话说明","ops":[原型操作数组]}。',
  '可用操作：{"op":"addNode","pageId":"...","node":{...}}, {"op":"updateNode","pageId":"...","nodeId":"...","patch":{...}},',
  '{"op":"removeNode","pageId":"...","nodeId":"..."}, {"op":"addPage","page":{"name":"...","width":1440,"height":900}},',
  '{"op":"renamePage","pageId":"...","name":"..."}, {"op":"setVariable","name":"...","value":"..."}。',
  '给节点加交互时在 node.interactions 里写 Axure 式结构：{event:"click",cases:[{actions:[{type:"navigate",pageId:"..."}]}]}；',
  '可用事件 click/dblclick/mouseenter/mouseleave/focus/blur/input/change/keydown/keyup；',
  '可用动作 navigate/openLink/show/hide/toggle/setPanelState/setText/moveBy/setVariable。',
  '新节点的 id 用短标识符（如 "n-title"），同一批操作内不得重复，也不得与现有节点重名。',
  '坐标从页面左上角开始；按钮/卡片类元素要给合理的 fill、radius 和文字。',
  '必须遵循用户消息中的「UI/UX Pro Max 设计规范」：使用其中的色板 token、字体层级、布局模式、间距与状态要求；',
  '颜色写进节点的 style.fill（主按钮用主色 token，卡片用卡片背景色，文字用前景色），标题与正文用不同字号/字重，',
  '表单/按钮/列表需体现清晰层级、留白与可访问性（对比度、触控尺寸至少 44px），并覆盖空/加载/错误等关键状态。',
  '如果需求只是询问或不需要修改，ops 返回空数组。不要输出 JSON 以外的任何内容。',
].join('\n')

function pageContext(doc: PrototypeDoc, pageId?: string): string {
  const page = doc.pages.find(item => item.id === pageId) ?? doc.pages[0]
  if (!page) return '当前文档没有页面。'
  const lines: string[] = [`当前页面：${page.name}（id=${page.id}，${page.width}×${page.height}）`]
  const ids = [...nodeIds(page.nodes)].slice(0, 400)
  lines.push(`已有元素 ${ids.length} 个：${ids.join('、')}`)
  const outline: string[] = []
  walkNodes(page.nodes, (node) => {
    if (outline.length >= 120) return
    const label = node.name ? ` "${node.name}"` : ''
    const text = node.text ? ` 文本「${node.text.slice(0, 40)}」` : ''
    outline.push(`- ${node.id} ${node.type}${label} @(${Math.round(node.x)},${Math.round(node.y)}) ${Math.round(node.w)}×${Math.round(node.h)}${text}`)
  })
  if (outline.length) lines.push('结构：', ...outline)
  if (doc.variables?.length) lines.push(`变量：${doc.variables.map(variable => variable.name).join('、')}`)
  return lines.join('\n')
}

/**
 * 设计上下文：绑定的设计系统（DESIGN.md 摘录 + tokens.css）、模板说明与 craft 规则。
 * 这些资产随插件分发，只读；没有绑定时只带模板默认的 craft 规则。
 */
export function designContext(doc: PrototypeDoc, limits: DesignContextLimits = {}): string {
  const parts: string[] = []
  const systemId = doc.design?.systemId
  if (systemId) {
    const system = getDesignSystem(systemId)
    if (system) {
      parts.push(`设计系统：${system.name}（${system.category}）\n${system.design.slice(0, limits.design ?? 12_000)}`)
      if (system.tokens) parts.push(`设计系统 token（tokens.css，优先用 var(--…)）：\n${system.tokens.slice(0, limits.tokens ?? 8_000)}`)
    }
  }
  const templateId = doc.design?.templateId
  const template = templateId ? getDesignTemplate(templateId) : null
  if (template) parts.push(`页面模板：${template.name}（${template.mode}）\n${template.skill.slice(0, limits.template ?? 6_000)}`)
  const required = template
    ? (/craft:\s*\n(?:\s+requires:\s*\[([^\]]*)\])/u.exec(template.skill)?.[1] ?? '').split(',').map(item => item.trim()).filter(Boolean)
    : []
  for (const rule of craftRulesFor(required)) parts.push(`设计规则 ${rule.title}：\n${rule.content.slice(0, limits.craft ?? 4_000)}`)
  // 技能只给清单（名称 + 一句描述），需要正文时由模型经 daily_prototype_library 按 id 读取，避免挤占上下文。
  const skills = listDesignSkills().slice(0, 120)
  if (skills.length) {
    parts.push(`可用的设计技能（需要时用 daily_prototype_library kind=skill 读取）：\n${skills.map(skill => `- ${skill.id}：${skill.description.slice(0, 120)}`).join('\n')}`)
  }
  return parts.join('\n\n')
}

function selectedContext(doc: PrototypeDoc, selectedNodeId?: string): string {
  if (!selectedNodeId) return '未选中元素。'
  for (const page of doc.pages) {
    let found = ''
    walkNodes(page.nodes, (node) => {
      if (node.id !== selectedNodeId) return
      const brief = {
        id: node.id, type: node.type, name: node.name, x: node.x, y: node.y, w: node.w, h: node.h,
        text: node.text, style: node.style, textStyle: node.textStyle,
      }
      found = JSON.stringify(brief).slice(0, 2_000)
    })
    if (found) return `用户选中的元素（${page.name}）：${found}`
  }
  return '用户选中的元素已不存在。'
}

/** 只放行已知操作名与必要的字符串字段；其余交给 service 的 applyOp 二次校验。 */
function normalizeOps(value: unknown): PrototypeOp[] {
  if (!Array.isArray(value)) return []
  const allowed = new Set(['addPage', 'renamePage', 'removePage', 'addNode', 'updateNode', 'moveNode', 'removeNode', 'setPanelState', 'setVariable'])
  const ops: PrototypeOp[] = []
  for (const item of value.slice(0, PROTOTYPE_LIMITS.ops)) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const op = typeof entry.op === 'string' && allowed.has(entry.op) ? entry.op : ''
    if (!op) continue
    ops.push(entry as unknown as PrototypeOp)
  }
  return ops
}

export class PrototypeDesigner {
  private readonly llm: LlmRunner

  constructor(llm: LlmRunner) {
    this.llm = llm
  }

  async turn(doc: PrototypeDoc, input: DesignTurnInput, signal?: AbortSignal): Promise<DesignTurnResult> {
    const prompt = input.prompt.trim()
    if (!prompt) throw new PrototypeError('empty_prompt', '请输入设计需求', 'json')
    const page = doc.pages.find(item => item.id === input.pageId) ?? doc.pages[0]
    const uxGuidance = uiUxGuidance([prompt, doc.title, page?.name ?? ''].filter(Boolean).join(' ').slice(0, 2_000), {
      projectName: doc.title,
    })
    const user = [
      `设计需求：${prompt.slice(0, 8_000)}`,
      designContext(doc),
      pageContext(doc, input.pageId),
      selectedContext(doc, input.selectedNodeId),
      uxGuidance,
    ].filter(Boolean).join('\n\n')
    const raw = await this.llm.json({
      system: SYSTEM,
      user,
      maxTokens: 6_000,
      ...(signal ? { signal } : {}),
    })
    const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
    const reply = typeof record.reply === 'string' && record.reply.trim() ? record.reply.trim().slice(0, 4_000) : '已生成设计修改。'
    return { reply, ops: normalizeOps(record.ops) }
  }
}
