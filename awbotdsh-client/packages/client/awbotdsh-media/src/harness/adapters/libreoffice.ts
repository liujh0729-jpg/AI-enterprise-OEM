/**
 * LibreOffice 转换适配器：把文档在无界面模式下转换/导出成另一种格式。
 *
 * 设计取自 CLI-Anything（Apache-2.0，HKUDS）的 LibreOffice harness：
 * `soffice --headless --convert-to <格式> --outdir <目录> <文件>`。
 * 先规划（可预演）再执行；可执行文件名可能是 `soffice` 或 `libreoffice`。
 *
 * @module harness/adapters/libreoffice
 */
import { basename, extname, join } from 'node:path'
import { existsSync } from 'node:fs'
import { runProcess } from '../../reverse/process.js'
import { insideRoot, nonEmptyString, oneOf } from '../validate.js'
import { HarnessError } from '../output.js'

/** 允许的转换目标格式及说明（白名单，防止把任意参数塞进命令）。 */
export const CONVERT_FORMATS: Readonly<Record<string, string>> = {
  pdf: 'PDF 文档',
  docx: 'Word 文档',
  odt: 'OpenDocument 文本',
  xlsx: 'Excel 工作簿',
  ods: 'OpenDocument 表格',
  csv: '逗号分隔表格（只导出首个工作表）',
  pptx: 'PowerPoint 演示文稿',
  odp: 'OpenDocument 演示文稿',
  txt: '纯文本',
  html: 'HTML 网页',
  md: 'Markdown（经 HTML 中间格式）',
  rtf: '富文本',
  epub: '电子书',
  png: 'PNG 图片（只导出第一页）',
  jpg: 'JPEG 图片（只导出第一页）',
}

/** 一次转换的规划。 */
export interface ConvertPlan {
  readonly args: readonly string[]
  /** 预期的输出文件绝对路径。 */
  readonly expectedOutput: string
  readonly warnings: readonly string[]
}

/** 探测结果。 */
export interface LibreOfficeProbe {
  readonly available: boolean
  readonly version?: string
  readonly executable?: string
  readonly hint: string
}

/** 安装建议。 */
const INSTALL_HINT = '安装 LibreOffice（libreoffice.org）；Windows 下可执行文件通常是 soffice.exe。'

/**
 * 规划一次转换。
 * @param options - 输入、输出目录、目标格式与是否覆盖。
 * @param root - 项目根目录：输入与输出都必须落在其中。
 * @returns 命令参数、预期输出与提示。
 */
export function buildConvertPlan (
  options: {
    readonly input: string
    readonly outputDir: string
    readonly format: string
    readonly filter?: string
    readonly overwrite?: boolean
  },
  root: string,
): ConvertPlan {
  const input = insideRoot(options.input, root, 'input')
  const outputDir = insideRoot(options.outputDir, root, 'outputDir')
  const format = oneOf(options.format.toLowerCase(), Object.keys(CONVERT_FORMATS), 'format')
  const base = basename(input, extname(input))
  const expectedOutput = join(outputDir, `${base}.${format}`)
  const warnings: string[] = []
  if (existsSync(expectedOutput) && options.overwrite !== true) {
    warnings.push(`目标文件已存在，LibreOffice 可能会覆盖：${expectedOutput}（传 overwrite=true 明确覆盖）`)
  }
  if (format === 'csv') warnings.push('CSV 只导出第一个工作表，多表请分别导出或先拆表')
  const filter = options.filter === undefined ? '' : nonEmptyString(options.filter, 'filter', { maxLength: 120 })
  const args = [
    '--headless', '--norestore', '--convert-to', filter === '' ? format : `${format}:${filter}`,
    '--outdir', outputDir, input,
  ]
  return { args, expectedOutput, warnings }
}

/**
 * 探测本机的 LibreOffice（先 `soffice`，再 `libreoffice`）。
 * @param signal - 取消信号。
 */
export async function detectLibreOffice (signal?: AbortSignal): Promise<LibreOfficeProbe> {
  for (const executable of ['soffice', 'libreoffice']) {
    try {
      const result = await runProcess(executable, ['--version'], { ...signal === undefined ? {} : { signal }, timeoutMs: 30_000 })
      if (result.code === 0) {
        const version = (result.stdout || result.stderr).trim().split(/\r?\n/)[0] ?? ''
        return { available: true, executable, ...version === '' ? {} : { version: version.slice(0, 120) }, hint: INSTALL_HINT }
      }
    } catch {
      // 这个可执行文件不存在：试下一个名字。
    }
  }
  return { available: false, hint: INSTALL_HINT }
}

/**
 * 执行一次转换（调用方已确认 LibreOffice 可用）。
 * @param plan - 规划产物。
 * @param executable - soffice 或 libreoffice。
 * @param options - 取消信号。
 * @returns 预期输出路径与实际是否存在。
 */
export async function executeConvert (
  plan: ConvertPlan,
  executable: string,
  options: { readonly signal?: AbortSignal } = {},
): Promise<{ outputPath: string; produced: boolean; stderr: string }> {
  const runOptions = { ...options.signal === undefined ? {} : { signal: options.signal }, timeoutMs: 5 * 60_000 }
  const result = await runProcess(executable, [...plan.args], runOptions)
  if (result.code !== 0) throw new HarnessError('backend-failed', `LibreOffice 转换失败：${(result.stderr || result.stdout).trim().slice(-400)}`)
  return { outputPath: plan.expectedOutput, produced: existsSync(plan.expectedOutput), stderr: result.stderr.slice(-400) }
}

/**
 * 可用格式清单。
 * @returns 每行「格式：说明」。
 */
export function formatList (): string {
  return Object.entries(CONVERT_FORMATS).map(([format, note]) => `${format}：${note}`).join('\n')
}
