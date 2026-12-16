/**
 * AI 设计原型：把「需求描述 + 当前页面结构 + 选中元素」交给模型，模型只返回一组
 * 原型操作（addNode / updateNode / removeNode / addPage / renamePage 等），
 * 由调用方走既有的 revision 保护提交到画布。模型不直接改文档。
 */
import type { LlmRunner } from '../../llm.ts'
import { nodeIds, walkNodes } from './validate.ts'
import { PROTOTYPE_LIMITS, PrototypeError, type PrototypeDoc, type PrototypeOp } from './types.ts'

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
  '{"op":"renamePage","pageId":"...","name":"..."}。',
  '新节点的 id 用短标识符（如 "n-title"），同一批操作内不得重复，也不得与现有节点重名。',
  '坐标从页面左上角开始；按钮/卡片类元素要给合理的 fill、radius 和文字。',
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
    const user = [
      `设计需求：${prompt.slice(0, 8_000)}`,
      pageContext(doc, input.pageId),
      selectedContext(doc, input.selectedNodeId),
    ].join('\n\n')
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
