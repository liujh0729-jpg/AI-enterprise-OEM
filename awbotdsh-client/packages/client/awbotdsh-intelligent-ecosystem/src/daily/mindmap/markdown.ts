/**
 * Markdown 导出：面向阅读与粘贴，不承担 AI 大纲的往返职责。
 */
import type { MindMapDoc, MindMapNode, MindMapSheet } from './types.ts'
import { findSheet } from './validate.ts'

export interface MarkdownOptions {
  sheetId?: string
  includeNotes?: boolean
  includeMeta?: boolean
}

function escapeText(value: string): string {
  return value.replace(/([\\`*_[\]<>])/g, '\\$1')
}

function linkOf(node: MindMapNode): string {
  const text = escapeText(node.text || '未命名主题')
  return node.href ? `[${text}](${node.href})` : text
}

function suffix(node: MindMapNode): string {
  const parts = [
    ...(node.markers ?? []).map(marker => `[${marker}]`),
    ...(node.labels ?? []).map(label => `\`${label}\``),
  ]
  return parts.length ? ` ${parts.join(' ')}` : ''
}

function nodeLines(node: MindMapNode, indent: number, options: MarkdownOptions): string[] {
  const lines = [`${'  '.repeat(indent)}- ${linkOf(node)}${suffix(node)}`]
  if (options.includeNotes && node.note) {
    for (const line of node.note.split('\n')) lines.push(`${'  '.repeat(indent + 1)}> ${line}`)
  }
  for (const child of node.children ?? []) lines.push(...nodeLines(child, indent + 1, options))
  return lines
}

function sheetMarkdown(sheet: MindMapSheet, options: MarkdownOptions): string[] {
  const lines = [`# ${linkOf(sheet.root)}${suffix(sheet.root)}`]
  if (options.includeNotes && sheet.root.note) {
    for (const line of sheet.root.note.split('\n')) lines.push(`> ${line}`)
  }
  for (const child of sheet.root.children ?? []) lines.push(...nodeLines(child, 0, options))
  if (options.includeMeta) {
    const meta: string[] = []
    if (sheet.relationships?.length) {
      meta.push('## 关系')
      for (const relation of sheet.relationships) {
        meta.push(`- ${relation.from} → ${relation.to}${relation.label ? `：${relation.label}` : ''}`)
      }
    }
    const summaries: string[] = []
    const boundaries: string[] = []
    const walk = (node: MindMapNode): void => {
      for (const summary of node.summaries ?? []) summaries.push(`- ${node.text}：${summary.text}`)
      for (const boundary of node.boundaries ?? []) boundaries.push(`- ${node.text}${boundary.text ? `：${boundary.text}` : ''}`)
      for (const child of node.children ?? []) walk(child)
    }
    walk(sheet.root)
    if (summaries.length) meta.push('## 摘要', ...summaries)
    if (boundaries.length) meta.push('## 边界', ...boundaries)
    if (meta.length) lines.push('', ...meta)
  }
  return lines
}

export function toMarkdown(doc: MindMapDoc, options: MarkdownOptions = {}): string {
  if (options.sheetId) return `${sheetMarkdown(findSheet(doc, options.sheetId), options).join('\n')}\n`
  const blocks: string[] = []
  for (const sheet of doc.sheets) {
    blocks.push(sheetMarkdown(sheet, options).join('\n'))
  }
  return `${blocks.join('\n\n')}\n`
}
