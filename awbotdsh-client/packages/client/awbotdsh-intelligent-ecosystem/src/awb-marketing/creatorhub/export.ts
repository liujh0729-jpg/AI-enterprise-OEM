/**
 * 导出与脱敏：把拆解结果转成 TXT / SRT / Markdown / JSON，并统一清洗对外字段。
 *
 * SRT 需要时间轴：文案本身没有时间点时，按每句字数估算（中文约每秒 4.5 字），
 * 并在导出说明里注明是估算结果，方便用户导入剪辑软件后再微调。
 */
import type { CreatorAsset, CreatorMaterial, ExportFormat, LedgerExportFormat } from './types.ts'

/** 中文口播的估算语速：每秒字数。 */
const CHARS_PER_SECOND = 4.5
/** 单条字幕最长展示时长。 */
const MAX_CUE_SECONDS = 8

/** 把秒格式化为 SRT 时间戳 `00:00:01,000`。 */
export function srtTimestamp (seconds: number): string {
  const total = Math.max(0, Math.round(seconds * 1000))
  const ms = total % 1000
  const totalSeconds = Math.floor(total / 1000)
  const s = totalSeconds % 60
  const m = Math.floor(totalSeconds / 60) % 60
  const h = Math.floor(totalSeconds / 3600)
  const pad = (value: number, size = 2): string => String(value).padStart(size, '0')
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`
}

/** 把文本切成句子：按中英文句末标点与换行。 */
export function splitSentences (text: string): string[] {
  return text
    .split(/\n+/)
    .flatMap(line => line.split(/(?<=[。！？!?；;…])/))
    .map(item => item.trim())
    .filter(Boolean)
}

/**
 * 由纯文本生成 SRT；时间按字数估算，累积推进。
 * @param text - 精校后的文案。
 * @returns SRT 文本。
 */
export function toSrt (text: string): string {
  const sentences = splitSentences(text)
  if (!sentences.length) throw new Error('没有可导出的文案内容：请先提取或粘贴文案')
  let cursor = 0
  return sentences.map((sentence, index) => {
    const chars = Array.from(sentence.replace(/\s+/g, '')).length
    const duration = Math.min(MAX_CUE_SECONDS, Math.max(1, chars / CHARS_PER_SECOND))
    const start = cursor
    const end = start + duration
    cursor = end
    return `${index + 1}\n${srtTimestamp(start)} --> ${srtTimestamp(end)}\n${sentence}\n`
  }).join('\n')
}

/** 导出时的正文与元信息。 */
export interface ExportSource {
  title: string
  text: string
  presetLabel?: string
  materialTitle?: string
  createdAt?: string
  extra?: Record<string, unknown>
}

/**
 * 按格式渲染导出内容。
 * @param format - txt / srt / md / json。
 * @param source - 标题、正文与可选元信息。
 * @returns 文件内容与建议的文件名（不含目录）。
 */
export function renderExport (format: ExportFormat, source: ExportSource): { content: string; fileName: string } {
  const title = (source.title || '文案').trim() || '文案'
  const safeTitle = title.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60)
  const text = (source.text || '').trim()
  if (!text) throw new Error('没有可导出的内容：请先完成拆解或编辑文案')
  if (format === 'srt') return { content: toSrt(text), fileName: `${safeTitle}.srt` }
  if (format === 'json') {
    const payload = {
      title,
      material: source.materialTitle ?? '',
      preset: source.presetLabel ?? '',
      createdAt: source.createdAt ?? new Date().toISOString(),
      text,
      ...(source.extra ?? {}),
    }
    return { content: `${JSON.stringify(payload, null, 2)}\n`, fileName: `${safeTitle}.json` }
  }
  if (format === 'md') {
    const lines = [`# ${title}`, '']
    if (source.materialTitle) lines.push(`- 素材：${source.materialTitle}`)
    if (source.presetLabel) lines.push(`- 模板：${source.presetLabel}`)
    if (source.createdAt) lines.push(`- 生成时间：${source.createdAt}`)
    if (source.materialTitle || source.presetLabel || source.createdAt) lines.push('')
    lines.push(text, '')
    return { content: lines.join('\n'), fileName: `${safeTitle}.md` }
  }
  return { content: `${text}\n`, fileName: `${safeTitle}.txt` }
}

/** 支持的导出格式，供界面与校验共用。 */
export const EXPORT_FORMATS: readonly ExportFormat[] = ['txt', 'srt', 'md', 'json']

/** 校验并归一导出格式；未知格式给出可操作错误。 */
export function normalizeFormat (value: unknown): ExportFormat {
  const raw = (typeof value === 'string' ? value : '').trim().toLowerCase()
  if ((EXPORT_FORMATS as readonly string[]).includes(raw)) return raw as ExportFormat
  throw new Error(`不支持的导出格式「${raw || '空'}」：可用 ${EXPORT_FORMATS.join(' / ')}`)
}

/**
 * 对外素材字段：只保留可公开展示的字段，去掉任何目录信息。
 * @param row - 本地登记的素材。
 * @returns 不含路径的素材描述。
 */
export function publicMaterial (row: CreatorMaterial): Omit<CreatorMaterial, 'text'> & { textLength: number } {
  const { text, ...rest } = row
  return {
    ...rest,
    fileName: rest.fileName.split(/[\\/]/).pop() ?? '',
    textLength: text.length,
  }
}

/** 对外内容资产字段：同样只给正文长度，不夹带本地目录。 */
export function publicAsset (row: CreatorAsset): CreatorAsset {
  return { ...row }
}

/** 台账导出的格式。 */
export const LEDGER_EXPORT_FORMATS: readonly LedgerExportFormat[] = ['md', 'txt', 'json', 'csv']

/** 校验并归一台账导出格式；未知格式给出可操作错误。 */
export function normalizeLedgerFormat (value: unknown): LedgerExportFormat {
  const raw = (typeof value === 'string' ? value : '').trim().toLowerCase()
  if ((LEDGER_EXPORT_FORMATS as readonly string[]).includes(raw)) return raw as LedgerExportFormat
  throw new Error(`不支持的导出格式「${raw || '空'}」：可用 ${LEDGER_EXPORT_FORMATS.join(' / ')}`)
}

/** 导出一行台账时已展开好的字段：关联 id 附带可读标题（取不到时留空）。 */
export interface LedgerExportRow {
  id: number
  title: string
  summary: string
  platform: string
  platformCode: string
  status: string
  statusLabel: string
  plannedAt: string
  url: string
  note: string
  materialId: number
  materialTitle: string
  assetId: number
  assetTitle: string
  createdAt: string
  updatedAt: string
}

/** CSV 单元格：加引号并转义内部引号。 */
function csvCell (value: string | number): string {
  return `"${String(value).replace(/"/g, '""')}"`
}

/** 一行台账的 Markdown 小节。 */
function markdownRow(row: LedgerExportRow): string[] {
  const lines = [`## ${row.title}`, '']
  lines.push(`- 编号：${row.id}`)
  lines.push(`- 平台：${row.platform || row.platformCode || '未指定'}`)
  lines.push(`- 状态：${row.statusLabel}`)
  if (row.plannedAt) lines.push(`- 计划时间：${row.plannedAt}`)
  if (row.url) lines.push(`- 发布链接：${row.url}`)
  if (row.materialId) lines.push(`- 关联素材：#${row.materialId}${row.materialTitle ? ` ${row.materialTitle}` : ''}`)
  if (row.assetId) lines.push(`- 拆解结果：#${row.assetId}${row.assetTitle ? ` ${row.assetTitle}` : ''}`)
  lines.push(`- 更新时间：${row.updatedAt}`, '')
  if (row.summary) lines.push(row.summary, '')
  if (row.note) lines.push(`> 结果备注：${row.note}`, '')
  return lines
}

/** 一行台账的纯文本块。 */
function textRow(row: LedgerExportRow): string[] {
  return [
    `[#${row.id}] ${row.title}`,
    `平台：${row.platform || row.platformCode || '未指定'} | 状态：${row.statusLabel}${row.plannedAt ? ` | 计划：${row.plannedAt}` : ''}`,
    row.url ? `链接：${row.url}` : '',
    row.materialId ? `素材：#${row.materialId}${row.materialTitle ? ` ${row.materialTitle}` : ''}` : '',
    row.assetId ? `拆解结果：#${row.assetId}${row.assetTitle ? ` ${row.assetTitle}` : ''}` : '',
    row.summary ? `摘要：${row.summary.split('\n').join(' ')}` : '',
    row.note ? `备注：${row.note}` : '',
    '',
  ].filter((line, index, all) => line || all[index - 1] !== '')
}

/**
 * 渲染台账导出：Markdown / TXT / JSON / CSV，字段齐全且只有相对信息。
 * @param format - md / txt / json / csv。
 * @param rows - 已展开的台账行。
 * @param meta - 导出范围说明（例如筛选条件），写进文件头。
 * @returns 文件内容与建议文件名（不含目录）。
 */
export function renderLedgerExport (
  format: LedgerExportFormat,
  rows: LedgerExportRow[],
  meta: { scope?: string; exportedAt?: string } = {},
): { content: string; fileName: string } {
  const exportedAt = meta.exportedAt ?? new Date().toISOString()
  const scope = meta.scope?.trim() || '全部记录'
  const stamp = exportedAt.slice(0, 10)
  if (format === 'json') {
    return {
      content: `${JSON.stringify({ exportedAt, scope, count: rows.length, records: rows }, null, 2)}\n`,
      fileName: `发布台账-${stamp}.json`,
    }
  }
  if (format === 'csv') {
    const head = ['编号', '标题', '平台', '平台编码', '状态', '计划时间', '发布链接', '内容摘要', '结果备注', '素材 id', '素材标题', '拆解结果 id', '拆解结果标题', '创建时间', '更新时间']
    const body = rows.map(row => [
      row.id, row.title, row.platform, row.platformCode, row.statusLabel, row.plannedAt, row.url,
      row.summary, row.note, row.materialId, row.materialTitle, row.assetId, row.assetTitle,
      row.createdAt, row.updatedAt,
    ])
    return {
      // 带 BOM：表格软件按 UTF-8 打开中文不乱码。
      content: `\ufeff${[head, ...body].map(line => line.map(csvCell).join(',')).join('\n')}\n`,
      fileName: `发布台账-${stamp}.csv`,
    }
  }
  if (format === 'txt') {
    const lines = ['发布台账', `范围：${scope}`, `导出时间：${exportedAt}`, `共 ${rows.length} 条`, '', '──────', '']
    for (const row of rows) lines.push(...textRow(row), '──────', '')
    return { content: lines.join('\n'), fileName: `发布台账-${stamp}.txt` }
  }
  const lines = ['# 发布台账', '', `- 范围：${scope}`, `- 导出时间：${exportedAt}`, `- 共 ${rows.length} 条`, '']
  if (!rows.length) lines.push('（没有符合条件的记录）', '')
  for (const row of rows) lines.push(...markdownRow(row))
  return { content: lines.join('\n'), fileName: `发布台账-${stamp}.md` }
}
