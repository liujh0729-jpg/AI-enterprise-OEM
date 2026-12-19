/**
 * Mermaid 文本到本机结构的纯转换：流程图 → 节点/连线，思维导图 → Markdown 大纲。
 *
 * 借鉴 AFFiNE 的 mermaid 渲染模块，但这里不做渲染：转换结果直接喂给已有的
 * 流程图、思维导图服务，避免在插件里再养一个图表引擎。
 */

/** Mermaid 图种类。 */
export type MermaidKind = 'flowchart' | 'mindmap' | 'sequence' | 'other'

/** 流程图节点与连线。 */
export interface MermaidFlow {
  nodes: Array<{ id: string; label: string }>
  edges: Array<{ from: string; to: string; label: string }>
}

/**
 * 按首行识别图种类。
 * @param source - Mermaid 文本。
 * @returns 种类；无法识别为 other。
 */
export function mermaidKind(source: string): MermaidKind {
  const first = source.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('%%')) ?? ''
  if (/^(flowchart|graph)\b/i.test(first)) return 'flowchart'
  if (/^mindmap\b/i.test(first)) return 'mindmap'
  if (/^sequenceDiagram\b/i.test(first)) return 'sequence'
  return 'other'
}

/**
 * 节点定义：`A[标签]`、`A(标签)`、`A{标签}`、`A((圆))`、`A([体育场])`、`A[[子程序]]`、`A[(数据库)]`、裸 `A`。
 * 括号种类按最长优先整段匹配；id 不能以连字符开头，否则会把 `-->` 当成节点。
 */
const nodeDef = /([A-Za-z0-9_\u4e00-\u9fff](?:[A-Za-z0-9_\u4e00-\u9fff-]*[A-Za-z0-9_\u4e00-\u9fff])?)\s*(?:\(\(([^)]*)\)\)|\(\[([^\]]*)\]\)|\[\[([^\]]*)\]\]|\[\(([^)]*)\)\]|\[([^\]]*)\]|\(([^)]*)\)|\{([^}]*)\})?/g

/**
 * 去掉边标签，只留连线骨架：`|文字|` 与中缀 `-- 文字 -->` 都是注释，不是节点。
 * @param segment 一行 Mermaid（可能含多个节点定义与连线）。
 * @returns 标签被替换为空白后的文本。
 */
function withoutEdgeLabels(segment: string): string {
  return segment
    .replace(/\|[^|]*\|/g, ' ')
    .replace(/(?<=[A-Za-z0-9_\u4e00-\u9fff)\]}])[ \t]+([^->|]+?)[ \t]+-->/g, ' -->')
}

/** 一个箭头（可带两端或中缀标签）：`-->|文字|`、`-- 文字 -->`、`-.->`、`==>`、`---`。 */
const arrowPattern = /(--\s*([^->|]+?)\s*-->|-->\s*\|([^|]*)\||-\.->|==>|---+>?|-->)/gu

/** 节点定义换成裸 id，便于后续按「id 连线 id」解析。 */
function stripNodeDefs(line: string): string {
  return line.replace(nodeDef, (_whole, id: string) => id)
}

/** 一行里一个连接片段的解析结果。 */
interface SegmentLink {
  from: string
  to: string
  label: string
}

/**
 * 解析一行的连线片段：节点 id 与箭头交替出现，箭头两侧的 id 就是 from/to。
 * @param plain 已去掉节点定义与边标签中非节点的片段。
 * @returns 所有可识别的连线。
 */
function linksOf(plain: string): SegmentLink[] {
  const tokens: Array<{ kind: 'id'; id: string } | { kind: 'arrow'; label: string }> = []
  const idPattern = /[A-Za-z0-9_\u4e00-\u9fff](?:[A-Za-z0-9_\u4e00-\u9fff-]*[A-Za-z0-9_\u4e00-\u9fff])?/gu
  let cursor = 0
  for (const match of plain.matchAll(arrowPattern)) {
    const before = plain.slice(cursor, match.index)
    for (const id of before.matchAll(idPattern)) tokens.push({ kind: 'id', id: id[0] })
    const infix = match[2] ?? ''
    const suffix = match[3] ?? ''
    tokens.push({ kind: 'arrow', label: (infix || suffix).trim() })
    cursor = match.index + match[0].length
  }
  for (const id of plain.slice(cursor).matchAll(idPattern)) tokens.push({ kind: 'id', id: id[0] })
  const links: SegmentLink[] = []
  for (let index = 1; index < tokens.length - 1; index += 1) {
    const arrow = tokens[index]
    const from = tokens[index - 1]
    const to = tokens[index + 1]
    if (arrow?.kind !== 'arrow' || from?.kind !== 'id' || to?.kind !== 'id') continue
    links.push({ from: from.id, to: to.id, label: arrow.label })
  }
  return links
}

/** 解析节点定义行，补充节点表；返回该行里的标签覆盖。 */
function collectNodes(line: string, nodes: Map<string, string>): void {
  for (const match of line.matchAll(nodeDef)) {
    const id = match[1]
    if (!id) continue
    const label = (match[2] ?? match[3] ?? match[4] ?? match[5] ?? match[6] ?? match[7] ?? match[8] ?? '').trim()
    const previous = nodes.get(id) ?? ''
    if (label) nodes.set(id, label)
    else if (!nodes.has(id)) nodes.set(id, previous)
  }
}

/**
 * 流程图文本 → 节点与连线。
 * @param source - Mermaid 流程图文本。
 * @returns 去重后的节点（标签缺省用 id）与连线。
 * @throws 文本不是 flowchart/graph 时抛出中文错误。
 */
export function mermaidToFlow(source: string): MermaidFlow {
  if (mermaidKind(source) !== 'flowchart') throw new Error('不是流程图文本')
  const nodes = new Map<string, string>()
  const edges: MermaidFlow['edges'] = []
  const seen = new Set<string>()
  for (const rawLine of source.split('\n')) {
    const line = rawLine.split('%%')[0]?.trim() ?? ''
    if (!line || /^(flowchart|graph|subgraph|end|classDef|class|style|linkStyle|click|direction)\b/i.test(line)) continue
    for (const segment of line.split(';')) {
      // 先把中缀标签 `-- 文字 -->` 归一成 `-->|文字|`，节点收集与连线解析读同一份文本。
      const normalized = segment.replace(/(?<=[A-Za-z0-9_\u4e00-\u9fff)\]}])[ \t]*--[ \t]+([^->|]+?)[ \t]+-->/g, (_whole, label: string) => `-->|${label}|`)
      collectNodes(withoutEdgeLabels(normalized), nodes)
      const plain = stripNodeDefs(normalized)
      for (const link of linksOf(plain)) {
        const key = `${link.from}\u0000${link.to}\u0000${link.label}`
        if (!seen.has(key)) {
          seen.add(key)
          edges.push(link)
        }
      }
    }
  }
  return {
    nodes: [...nodes.entries()].map(([id, label]) => ({ id, label: label || id })),
    edges,
  }
}

/**
 * 思维导图文本 → Markdown 嵌套列表。
 * @param source - Mermaid mindmap 文本。
 * @returns 根为首行、子项按缩进用两空格加「- 」的 Markdown。
 * @throws 文本不是 mindmap 时抛出中文错误。
 */
export function mermaidToOutline(source: string): string {
  if (mermaidKind(source) !== 'mindmap') throw new Error('不是思维导图文本')
  const rows = source.split('\n')
    .map(line => ({ text: line.trim(), indent: line.replace(/\t/g, '  ').length - line.replace(/\t/g, '  ').trimStart().length }))
    .filter(row => row.text && !/^mindmap\b/i.test(row.text))
  if (!rows.length) return ''
  const levels = [...new Set(rows.map(row => row.indent))].sort((a, b) => a - b)
  const [root, ...children] = rows
  const lines = [`# ${root?.text ?? ''}`]
  for (const row of children) {
    const depth = Math.max(0, levels.indexOf(row.indent) - 1)
    lines.push(`${'  '.repeat(depth)}- ${row.text}`)
  }
  return lines.join('\n')
}

/**
 * 从 Markdown 里找出 mermaid 代码围栏。
 * @param markdown - Markdown 文本。
 * @returns 每个围栏的语言、内容与起始行号（从 1 起，指围栏第一行）。
 */
export function mermaidBlocks(markdown: string): Array<{ lang: string; source: string; startLine: number }> {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const result: Array<{ lang: string; source: string; startLine: number }> = []
  for (let index = 0; index < lines.length; index += 1) {
    const open = /^\s*(`{3,}|~{3,})\s*([\w-]*)\s*$/.exec(lines[index] ?? '')
    if (!open) continue
    const marker = open[1] ?? ''
    const lang = open[2] ?? ''
    const start = index
    const body: string[] = []
    for (index += 1; index < lines.length; index += 1) {
      const close = /^\s*(`{3,}|~{3,})\s*$/.exec(lines[index] ?? '')
      if (close && (close[1] ?? '')[0] === marker[0] && (close[1] ?? '').length >= marker.length) break
      body.push(lines[index] ?? '')
    }
    if (lang.toLowerCase() === 'mermaid') result.push({ lang, source: body.join('\n'), startLine: start + 1 })
  }
  return result
}
