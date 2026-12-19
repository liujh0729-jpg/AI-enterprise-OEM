/**
 * OCR 引擎与 PDF 页面识别编排。
 *
 * 引擎可注入（默认本机 Tesseract）；页面栅格化由调用方提供 renderPage，
 * 本模块只负责逐页识别、汇总置信度与生成可搜索的文字层，便于单测。
 * 没有引擎或语言包时返回可行动的错误，而不是假装识别成功。
 */
import { spawn } from 'node:child_process'

export interface OcrEngine {
  /** 引擎名，用于结果与错误提示。 */
  readonly name: string
  /** 已安装的语言列表；为空表示未知。 */
  languages(): Promise<string[]>
  /**
   * 识别一张图片。
   * @param image - PNG / JPEG 等图片字节。
   * @param options.language - 语言代码，如 chi_sim+eng。
   * @returns 文本行（自上而下）与置信度（0-100）。
   */
  recognize(image: Uint8Array, options?: { language?: string }): Promise<{ lines: string[]; confidence: number }>
}

export interface OcrPageResult {
  page: number
  lines: string[]
  confidence: number
}

export interface OcrDocumentResult {
  engine: string
  language: string
  pages: OcrPageResult[]
  /** 有文字的行数合计。 */
  lines: number
  /** 全文档平均置信度（0-100）。 */
  confidence: number
}

/** 默认语言：中文简体 + 英文；只有其中一种时 Tesseract 会报错，调用方可显式传 language。 */
export const DEFAULT_OCR_LANGUAGE = 'chi_sim+eng'

/** Tesseract 可执行文件：环境变量优先，否则取 PATH。 */
function tesseractCommand(): string {
  return process.env.AWBOT_TESSERACT?.trim() || 'tesseract'
}

/** 跑一个子进程并收集 stdout / stderr；超时或非零退出时报可行动错误。 */
function run(command: string, args: string[], input: Uint8Array, timeoutMs = 120_000): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true })
    const stdout: Buffer[] = []
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`OCR 超时（${Math.round(timeoutMs / 1000)} 秒）：可缩小页码范围后重试`))
    }, timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + String(chunk)).slice(-4000) })
    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      reject(new Error(error.code === 'ENOENT'
        ? `没有找到 OCR 引擎「${command}」：请安装 Tesseract，或在设置里指定 AWBOT_TESSERACT 路径`
        : `OCR 引擎启动失败：${error.message}`))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve({ stdout: Buffer.concat(stdout), stderr })
      else reject(new Error(`OCR 失败（退出码 ${String(code)}）：${stderr.trim() || '请确认已安装语言包'}`))
    })
    child.stdin.end(input)
  })
}

/** 基于本机 Tesseract 的 OCR 引擎：图片经 stdin 传入，按 TSV 读取行文本与置信度。 */
export function createTesseractEngine(command = tesseractCommand()): OcrEngine {
  return {
    name: 'tesseract',
    async languages(): Promise<string[]> {
      try {
        const { stdout } = await run(command, ['--list-langs'], new Uint8Array())
        return stdout.toString('utf8').split(/\r?\n/).map(line => line.trim()).filter(line => line && !/^List of available/i.test(line))
      } catch {
        return []
      }
    },
    async recognize(image, options = {}): Promise<{ lines: string[]; confidence: number }> {
      if (!image.length) throw new Error('OCR 输入图片为空')
      const language = (options.language ?? DEFAULT_OCR_LANGUAGE).trim() || DEFAULT_OCR_LANGUAGE
      const { stdout } = await run(command, ['stdin', 'stdout', '-l', language, 'tsv'], image)
      const byLine = new Map<string, { words: string[]; confidence: number[] }>()
      for (const row of stdout.toString('utf8').split(/\r?\n/).slice(1)) {
        const parts = row.split('\t')
        if (parts.length < 12) continue
        const word = (parts[11] ?? '').trim()
        const confidence = Number(parts[10])
        if (!word || !Number.isFinite(confidence) || confidence < 0) continue
        const key = `${parts[2] ?? ''}:${parts[3] ?? ''}:${parts[4] ?? ''}`
        const bucket = byLine.get(key) ?? { words: [], confidence: [] }
        bucket.words.push(word)
        bucket.confidence.push(confidence)
        byLine.set(key, bucket)
      }
      const groups = [...byLine.values()]
      const lines = groups.map(group => group.words.join(' ')).filter(Boolean)
      const meanOf = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length)
      const confidence = groups.length
        ? Math.round(groups.reduce((sum, group) => sum + meanOf(group.confidence), 0) / groups.length)
        : 0
      return { lines, confidence }
    },
  }
}

/**
 * 识别 PDF 的指定页。
 * @param engine - OCR 引擎。
 * @param pages - 要识别的页码（1 起）；空数组表示全部。
 * @param total - 文档总页数。
 * @param renderPage - 把一页渲染成图片字节；由宿主注入 pdfjs/canvas 实现。
 * @param options.language - 语言代码。
 * @returns 每页的文字行、置信度与全文档汇总。
 */
export async function ocrPdfPages(
  engine: OcrEngine,
  pages: number[],
  total: number,
  renderPage: (page: number) => Promise<Uint8Array>,
  options: { language?: string } = {},
): Promise<OcrDocumentResult> {
  const language = (options.language ?? DEFAULT_OCR_LANGUAGE).trim() || DEFAULT_OCR_LANGUAGE
  const wanted = (pages.length ? [...new Set(pages)] : Array.from({ length: total }, (_, index) => index + 1))
    .filter(page => Number.isInteger(page) && page >= 1 && page <= total)
    .sort((a, b) => a - b)
  if (!wanted.length) throw new Error(`页码无效：文档共 ${total} 页`)
  const results: OcrPageResult[] = []
  for (const page of wanted) {
    const image = await renderPage(page)
    if (!image.length) throw new Error(`第 ${page} 页没有渲染出图像`)
    const recognized = await engine.recognize(image, { language })
    results.push({ page, lines: recognized.lines, confidence: recognized.confidence })
  }
  const lines = results.reduce((sum, item) => sum + item.lines.length, 0)
  const confidence = results.length
    ? Math.round(results.reduce((sum, item) => sum + item.confidence, 0) / results.length)
    : 0
  return { engine: engine.name, language, pages: results, lines, confidence }
}

/** 把 OCR 文本行按 A4 页面写成带文字层的新 PDF 页（复用文本行 PDF 生成器）。 */
export function ocrPagesToTextLines(
  pages: Array<{ lines: string[] }>,
): Array<Array<{ text: string; x: number; y: number; size: number }>> {
  return pages.map(page => page.lines.map((text, index) => ({ text, x: 48, y: 800 - index * 16, size: 11 })))
}
