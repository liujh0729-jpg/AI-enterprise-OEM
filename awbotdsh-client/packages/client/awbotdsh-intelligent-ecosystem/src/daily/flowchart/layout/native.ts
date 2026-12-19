/**
 * Archify 原生图类型渲染：把 10 种图型的 JSON-IR 文档交给 vendor 的渲染入口（子进程），
 * 得到带交互查看器的自包含 HTML。校验与布局都由上游完成，本文件只负责进程边界与临时文件。
 */
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FlowError } from '../types.ts'

/** 支持的图类型：与 vendor 下 renderers/<type>/render-<type>.mjs 一一对应。 */
export const NATIVE_DIAGRAM_TYPES = [
  'architecture', 'workflow', 'sequence', 'dataflow', 'lifecycle',
  'erd', 'class', 'tree', 'timeline', 'waterfall',
] as const

export type NativeDiagramType = typeof NATIVE_DIAGRAM_TYPES[number]

export function isNativeDiagramType(value: unknown): value is NativeDiagramType {
  return typeof value === 'string' && (NATIVE_DIAGRAM_TYPES as readonly string[]).includes(value)
}

/** 单次渲染的字节上限：输入 JSON 与输出 HTML 都按此约束。 */
const MAX_INPUT_BYTES = 8 * 1024 * 1024
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024
const RENDER_TIMEOUT_MS = 60_000

function rendererEntry(type: NativeDiagramType): string {
  return fileURLToPath(new URL(`./vendor/archify/renderers/${type}/render-${type}.mjs`, import.meta.url))
}

interface RunResult { code: number | null; stdout: string; stderr: string }

function runNode(args: string[], cwd: string): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, windowsHide: true })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => child.kill(), RENDER_TIMEOUT_MS)
    child.stdout.on('data', chunk => { stdout += String(chunk) })
    child.stderr.on('data', chunk => { stderr += String(chunk) })
    child.on('error', error => { clearTimeout(timer); reject(error) })
    child.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }) })
  })
}

export interface NativeRenderResult {
  type: NativeDiagramType
  title: string
  html: string
  bytes: number
}

/**
 * 渲染一份原生图类型文档为查看器 HTML。
 * @param type - 图类型。
 * @param document - Archify JSON-IR 文档（含 meta.title 与 meta.output）。
 */
export async function renderNativeDiagram(type: NativeDiagramType, document: unknown): Promise<NativeRenderResult> {
  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    throw new FlowError('invalid_document', '原生图表文档必须是 JSON 对象', 'document')
  }
  const meta = (document as { meta?: { title?: unknown; output?: unknown } }).meta
  const title = typeof meta?.title === 'string' && meta.title.trim() ? meta.title.trim().slice(0, 200) : type
  const output = typeof meta?.output === 'string' && /^[A-Za-z0-9._/-]+\.html$/u.test(meta.output) && !meta.output.includes('..')
    ? meta.output
    : `${type}.html`
  const payload = JSON.stringify(document)
  if (Buffer.byteLength(payload) > MAX_INPUT_BYTES) throw new FlowError('doc_too_large', '原生图表文档超过 8MB', 'document')

  const dir = await mkdtemp(join(tmpdir(), 'awbotdsh-native-diagram-'))
  try {
    const input = join(dir, `${type}.json`)
    const target = join(dir, output)
    await writeFile(input, payload, 'utf8')
    const result = await runNode([rendererEntry(type), input, target], dir)
    if (result.code !== 0) {
      const detail = (result.stderr || result.stdout).trim().split('\n').slice(0, 6).join('\n') || `渲染进程退出码 ${String(result.code)}`
      throw new FlowError('render_failed', `${type} 渲染失败：${detail}`, 'render')
    }
    const info = await stat(target).catch(() => null)
    if (!info?.isFile()) throw new FlowError('render_failed', `${type} 渲染没有产出 HTML`, 'render')
    if (info.size > MAX_OUTPUT_BYTES) throw new FlowError('doc_too_large', '渲染结果超过 32MB', 'render')
    const html = await readFile(target, 'utf8')
    return { type, title, html, bytes: info.size }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
