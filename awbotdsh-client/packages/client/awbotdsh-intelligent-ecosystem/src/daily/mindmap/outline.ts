/**
 * AI 友好的 Markdown 大纲：解析、序列化与按 ID 的增量合并。
 * 大纲只表达文本、层级、备注、标签、图标、链接、折叠与宽度；
 * 关系线、边界、摘要、图片与未知字段在合并时原样保留。
 */
import { randomUUID } from 'node:crypto'
import {
  MindMapError,
  type MindMapDoc,
  type MindMapNode,
  type MindMapSheet,
} from './types.ts'
import { cloneDoc, findSheet, walkSheetNodes } from './validate.ts'

interface ParsedNode {
  id?: string
  text: string
  note?: string
  href?: string
  labels: string[]
  markers: string[]
  collapsed: boolean
  width?: number
  children: ParsedNode[]
}

const TOKEN_RE = /\[([^\]]+)\]$/u
const LABEL_RE = /^label:(.+)$/u
const WIDTH_RE = /^width:(\d+)$/u

function unescapeText(value: string): string {
  return value.replace(/\\([\\\[\]])/g, '$1')
}

function escapeText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]').replace(/\s*\n\s*/g, ' ')
}

function parseLineBody(body: string): Omit<ParsedNode, 'children'> {
  const trimmed = body.trim()
  let rest = trimmed
  const labels: string[] = []
  const markers: string[] = []
  let collapsed = false
  let width: number | undefined
  let id: string | undefined
  // 从行尾反复剥离已知标记；未知方括号留在正文里。
  for (;;) {
    const idMatch = /\{#([a-zA-Z0-9_-]+)\}\s*$/u.exec(rest)
    if (idMatch) {
      id = idMatch[1]
      rest = rest.slice(0, idMatch.index).trimEnd()
      continue
    }
    const token = TOKEN_RE.exec(rest)
    if (!token) break
    const value = token[1] ?? ''
    if (value === 'collapsed') {
      collapsed = true
      rest = rest.slice(0, token.index).trimEnd()
      continue
    }
    const label = LABEL_RE.exec(value)
    if (label) {
      labels.push(label[1] ?? '')
      rest = rest.slice(0, token.index).trimEnd()
      continue
    }
    const kw = WIDTH_RE.exec(value)
    if (kw) {
      width = Number(kw[1])
      rest = rest.slice(0, token.index).trimEnd()
      continue
    }
    if (/^(priority-[1-5]|task-[a-z0-9-]+|flag-[a-z]+|star-[a-z]+|smiley-[a-z-]+|people-[a-z]+|symbol-[a-z]+|other-[a-z]+)$/u.test(value)) {
      markers.push(value)
      rest = rest.slice(0, token.index).trimEnd()
      continue
    }
    break
  }
  let href: string | undefined
  const link = /^\[(.*)\]\((.*)\)$/u.exec(rest.trim())
  if (link) {
    rest = unescapeText(link[1] ?? '')
    href = (link[2] ?? '').trim() || undefined
  }
  return {
    ...(id ? { id } : {}),
    text: unescapeText(rest),
    ...(href ? { href } : {}),
    labels,
    markers,
    collapsed,
    ...(width && width > 0 ? { width: Math.min(1200, width) } : {}),
  }
}

/** 解析大纲；返回根节点。行号用于错误信息。 */
export function parseOutline(source: string): ParsedNode {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  let root: ParsedNode | null = null
  const stack: Array<{ indent: number; node: ParsedNode }> = []
  let noteTarget: ParsedNode | null = null

  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index] ?? '').replace(/\t/g, '  ')
    if (!line.trim()) {
      noteTarget = null
      continue
    }
    if (line.trimStart().startsWith('>')) {
      if (!noteTarget) throw new MindMapError('invalid_outline', `第 ${index + 1} 行备注没有所属节点`, `line:${index + 1}`)
      const text = line.trimStart().replace(/^>\s?/u, '')
      noteTarget.note = noteTarget.note ? `${noteTarget.note}\n${text}` : text
      continue
    }
    const rootMatch = /^#\s+(.*)$/u.exec(line)
    if (rootMatch) {
      if (root) throw new MindMapError('invalid_outline', '大纲只能有一个 # 根节点', `line:${index + 1}`)
      const parsed = parseLineBody(rootMatch[1] ?? '')
      root = { ...parsed, children: [] }
      stack.length = 0
      stack.push({ indent: -2, node: root })
      noteTarget = root
      continue
    }
    const bullet = /^(\s*)-\s+(.*)$/u.exec(line)
    if (!bullet) {
      // 兼容纯文本标题：第一行没有 # 时当作根节点。
      if (!root) {
        const parsed = parseLineBody(line.trim())
        root = { ...parsed, children: [] }
        stack.length = 0
        stack.push({ indent: -2, node: root })
        noteTarget = root
        continue
      }
      throw new MindMapError('invalid_outline', `第 ${index + 1} 行不是有效的大纲行`, `line:${index + 1}`)
    }
    if (!root) throw new MindMapError('invalid_outline', '大纲必须以 # 根节点开头', `line:${index + 1}`)
    const indent = (bullet[1] ?? '').length
    const parsed = parseLineBody(bullet[2] ?? '')
    const node: ParsedNode = { ...parsed, children: [] }
    while (stack.length && (stack[stack.length - 1]?.indent ?? -2) >= indent) stack.pop()
    const parent = stack[stack.length - 1]
    if (!parent) throw new MindMapError('invalid_outline', `第 ${index + 1} 行缩进无法匹配父节点`, `line:${index + 1}`)
    if (indent !== parent.indent + 2) {
      throw new MindMapError('invalid_outline', `第 ${index + 1} 行缩进应比父节点多 2 个空格`, `line:${index + 1}`)
    }
    parent.node.children.push(node)
    stack.push({ indent, node })
    noteTarget = node
  }
  if (!root) throw new MindMapError('invalid_outline', '大纲为空', '')
  return root
}

function markerTokens(node: MindMapNode): string {
  return (node.markers ?? []).map(marker => `[${marker}]`).join(' ')
}

function nodeLine(node: MindMapNode, indent: number): string {
  const prefix = indent === 0 ? '- ' : `${' '.repeat(indent)}- `
  const link = node.href ? `[${escapeText(node.text)}](${node.href})` : escapeText(node.text)
  const tokens = [
    `{#${node.id}}`,
    markerTokens(node),
    ...(node.labels ?? []).map(label => `[label:${escapeText(label)}]`),
    ...(node.collapsed ? ['[collapsed]'] : []),
    ...(node.width ? [`[width:${node.width}]`] : []),
  ].filter(Boolean).join(' ')
  return `${prefix}${link} ${tokens}`.trimEnd()
}

function appendNode(lines: string[], node: MindMapNode, indent: number): void {
  if (node.collapsed) {
    // 折叠节点仍输出其子节点，方便大纲编辑；折叠状态由 [collapsed] 表达。
  }
  lines.push(nodeLine(node, indent))
  if (node.note) {
    for (const line of node.note.split('\n')) lines.push(`${' '.repeat(indent + 2)}> ${line}`)
  }
  for (const child of node.children ?? []) appendNode(lines, child, indent + 2)
}

/** 把一张工作表序列化为大纲。 */
export function serializeOutline(doc: MindMapDoc, sheetId?: string): string {
  const sheet = findSheet(doc, sheetId)
  const lines: string[] = []
  const root = sheet.root
  const link = root.href ? `[${escapeText(root.text)}](${root.href})` : escapeText(root.text)
  const tokens = [
    `{#${root.id}}`,
    markerTokens(root),
    ...(root.labels ?? []).map(label => `[label:${escapeText(label)}]`),
    ...(root.collapsed ? ['[collapsed]'] : []),
    ...(root.width ? [`[width:${root.width}]`] : []),
  ].filter(Boolean).join(' ')
  lines.push(`# ${link} ${tokens}`.trimEnd())
  if (root.note) for (const line of root.note.split('\n')) lines.push(`  > ${line}`)
  for (const child of root.children ?? []) appendNode(lines, child, 0)
  return `${lines.join('\n')}\n`
}

interface ReconcileState {
  existing: Map<string, MindMapNode>
  used: Set<string>
}

function applyFields(target: MindMapNode, parsed: ParsedNode): void {
  target.text = parsed.text
  if (parsed.note !== undefined) target.note = parsed.note
  else delete target.note
  if (parsed.href) target.href = parsed.href
  else delete target.href
  if (parsed.labels.length) target.labels = parsed.labels
  else delete target.labels
  if (parsed.markers.length) target.markers = parsed.markers
  else delete target.markers
  if (parsed.collapsed) target.collapsed = true
  else delete target.collapsed
  if (parsed.width) target.width = parsed.width
  else delete target.width
}

function reconcile(parsed: ParsedNode, state: ReconcileState, allowExisting: boolean): MindMapNode {
  if (parsed.id && state.used.has(parsed.id)) {
    throw new MindMapError('duplicate_id', `大纲里的节点 ID 重复：${parsed.id}`, 'outline')
  }
  let source: MindMapNode | undefined
  if (parsed.id && allowExisting) {
    const candidate = state.existing.get(parsed.id)
    if (candidate) source = structuredClone(candidate)
  }
  const node: MindMapNode = source ?? { id: parsed.id ?? randomUUID(), text: '' }
  state.used.add(node.id)
  applyFields(node, parsed)
  const children: MindMapNode[] = []
  for (const child of parsed.children) children.push(reconcile(child, state, allowExisting))
  if (children.length) node.children = children
  else delete node.children
  // 子节点数量变化后，摘要与边界的区间可能失效，按新长度裁剪。
  if (node.summaries) {
    const next = node.summaries
      .map((summary) => {
        const start = Math.min(summary.range[0], Math.max(0, children.length - 1))
        const end = Math.min(Math.max(summary.range[1], start + 1), children.length)
        return start < children.length ? { ...summary, range: [start, end] as [number, number] } : null
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item))
    if (next.length) node.summaries = next
    else delete node.summaries
  }
  if (node.boundaries) {
    const next = node.boundaries
      .map((boundary) => {
        if (boundary.range === 'master') return boundary
        const start = Math.min(boundary.range[0], Math.max(0, children.length - 1))
        const end = Math.min(Math.max(boundary.range[1], start + 1), children.length)
        return start < children.length ? { ...boundary, range: [start, end] as [number, number] } : null
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item))
    if (next.length) node.boundaries = next
    else delete node.boundaries
  }
  return node
}

function validIds(sheet: MindMapSheet): Set<string> {
  const ids = new Set<string>()
  walkSheetNodes(sheet, node => ids.add(node.id))
  return ids
}

/** 把大纲合并进现有文档：按 ID 复用节点，保留非大纲字段。 */
export function applyOutline(base: MindMapDoc, source: string, sheetId?: string): MindMapDoc {
  const parsed = parseOutline(source)
  const doc = cloneDoc(base)
  const sheet = findSheet(doc, sheetId)
  const existing = new Map<string, MindMapNode>()
  walkSheetNodes(sheet, (node) => { existing.set(node.id, node) })
  const state: ReconcileState = { existing, used: new Set() }
  const oldRoot = sheet.root
  // 根节点没有显式 ID 时沿用原标题的根。
  if (!parsed.id) parsed.id = oldRoot.id
  const nextRoot = reconcile(parsed, state, true)
  // 自由主题与标注不在大纲里，保留在根上，避免编辑大纲时丢失。
  if (oldRoot.detached?.length) {
    const detached = oldRoot.detached.filter(node => !state.used.has(node.id))
    if (detached.length) nextRoot.detached = detached
  }
  if (oldRoot.callouts?.length) {
    const callouts = oldRoot.callouts.filter(node => !state.used.has(node.id))
    if (callouts.length) nextRoot.callouts = callouts
  }
  sheet.root = nextRoot
  const ids = validIds(sheet)
  if (sheet.relationships) {
    const next = sheet.relationships.filter(relation => ids.has(relation.from) && ids.has(relation.to))
    if (next.length) sheet.relationships = next
    else delete sheet.relationships
  }
  doc.updatedAt = new Date().toISOString()
  return doc
}
