import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { text, uploads } from './shared.js'

/** One side's comparison verdict; `unknown` means the judge reply was not JSON. */
export interface ImageCompareVerdict {
  readonly winner: 'A' | 'B' | 'tie' | 'unknown'
  readonly scoreA: number | null
  readonly scoreB: number | null
  readonly reasons: string[]
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function stripFence(raw: string): string {
  return raw
    .split('\n')
    .filter(line => !line.trim().startsWith('```'))
    .join('\n')
    .trim()
}

function jsonWindow(body: string): string {
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  return start >= 0 && end > start ? body.slice(start, end + 1) : ''
}

/** Parse the first object-shaped JSON candidate in one judge reply. */
function jsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const body = stripFence(trimmed)
  for (const candidate of [trimmed, body, jsonWindow(body)]) {
    if (!candidate) continue
    try {
      const parsed: unknown = JSON.parse(candidate)
      const entry = record(parsed)
      if (entry !== null) return entry
    } catch {
      // A malformed candidate is expected; the next window may still be valid JSON.
    }
  }
  return null
}

function winnerOf(value: unknown): ImageCompareVerdict['winner'] {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (raw === 'a') return 'A'
  if (raw === 'b') return 'B'
  if (raw === 'tie' || raw === 'draw' || raw === '平局') return 'tie'
  return 'unknown'
}

/** 0-10 score clamped into range; anything not a finite number reads as absent. */
function scoreOf(value: unknown): number | null {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return null
  return Math.min(10, Math.max(0, Math.round(parsed * 10) / 10))
}

function reasonsOf(value: unknown): string[] {
  const rows = typeof value === 'string' ? [value] : Array.isArray(value) ? value : []
  return rows.flatMap((row) => {
    const line = typeof row === 'string' ? row.trim() : ''
    return line ? [line] : []
  })
}

/** A judge reply that is not JSON keeps its raw text as the only reason. */
function verdictOf(raw: string): ImageCompareVerdict {
  const entry = jsonObject(raw)
  if (entry === null) {
    const kept = raw.trim()
    return { winner: 'unknown', scoreA: null, scoreB: null, reasons: kept ? [kept] : [] }
  }
  return {
    winner: winnerOf(entry.winner),
    scoreA: scoreOf(entry.scoreA),
    scoreB: scoreOf(entry.scoreB),
    reasons: reasonsOf(entry.reasons),
  }
}

function judgePrompt(prompt: string, hasReference: boolean): string {
  return [
    '你是严格的图像评审。下面给你两张由同一提示词生成的图片，第一张是 A，第二张是 B。',
    `提示词：${prompt}`,
    ...(hasReference ? ['用户还提供了参考图；只比较两张结果与提示词（及参考图意图）的贴合程度。'] : []),
    '请从四个方面逐项比较：贴合提示词、细节质量、伪影、构图。',
    '只输出 JSON，不要输出其它文字，格式为：',
    '{"winner":"A"|"B"|"tie","scoreA":0-10,"scoreB":0-10,"reasons":["…"]}',
    'winner 必须是 A、B 或 tie；scoreA 与 scoreB 是两张图的分数；reasons 用中文逐条写依据。',
  ].join('\n')
}

async function runImageCompare(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const prompt = text(input.prompt)
  if (!prompt) throw new Error('请填写提示词')
  const modelA = text(input.modelA)
  const modelB = text(input.modelB)
  if (modelA && modelB && modelA === modelB) throw new Error('模型 A 与模型 B 相同：请换一个模型再对比')
  const judge = text(input.judge)
  const [reference] = uploads(input.images)
  const referenceImage = reference
    ? { name: reference.name, bytes: await run.read(reference.relative) }
    : undefined
  const request = {
    prompt,
    ...(referenceImage ? { images: [referenceImage] } : {}),
  }

  run.progress(0, 3, `模型 A 生成（${modelA || '默认'}）`)
  const filesA = await run.image({ ...request, ...(modelA ? { model: modelA } : {}) })
  const a = filesA[0]
  if (a === undefined) throw new Error('模型 A 没有返回可用产物')

  run.progress(1, 3, `模型 B 生成（${modelB || '默认'}）`)
  const filesB = await run.image({ ...request, ...(modelB ? { model: modelB } : {}) })
  const b = filesB[0]
  if (b === undefined) throw new Error('模型 B 没有返回可用产物')

  run.progress(2, 3, '视觉模型评判')
  const reply = await run.vision({
    prompt: judgePrompt(prompt, referenceImage !== undefined),
    images: [
      { name: `A-${a.path.split(/[\\/]/).pop() ?? 'a.png'}`, bytes: await run.read(a.relative) },
      { name: `B-${b.path.split(/[\\/]/).pop() ?? 'b.png'}`, bytes: await run.read(b.relative) },
    ],
    system: '你是图像质量评审。只比较给出的两张图，理由必须来自画面中可见的证据。',
    ...(judge ? { model: judge } : {}),
  })
  run.progress(3, 3, '完成')
  const verdict = verdictOf(reply)
  return {
    modelA: modelA || null,
    modelB: modelB || null,
    a,
    b,
    verdict: {
      winner: verdict.winner,
      scoreA: verdict.scoreA,
      scoreB: verdict.scoreB,
      reasons: verdict.reasons,
    },
  }
}

/** Native model comparison: one prompt through two image models, then a vision judge picks the better one. */
export const imageCompareExecutor: ToolExecutor = {
  fields: [
    {
      key: 'images',
      type: 'upload',
      accept: 'image',
      multiple: true,
      maxFiles: 1,
      label: { zh: '参考图', en: 'Reference image' },
      hint: { zh: '可选：文生图对比时不用上传。', en: 'Optional; not needed when comparing text-to-image.' },
    },
    {
      key: 'prompt',
      type: 'textarea',
      required: true,
      label: { zh: '提示词', en: 'Prompt' },
      placeholder: { zh: '两个模型收到同一段提示词', en: 'Both models receive the same prompt' },
    },
    {
      key: 'modelA',
      type: 'model',
      modelKind: 'image',
      label: { zh: '模型 A', en: 'Model A' },
      hint: modelFieldHint(),
    },
    {
      key: 'modelB',
      type: 'model',
      modelKind: 'image',
      label: { zh: '模型 B', en: 'Model B' },
      hint: modelFieldHint({ zh: '请与模型 A 不同', en: 'Pick a different model from A' }),
    },
    {
      key: 'judge',
      type: 'model',
      modelKind: 'vision',
      required: false,
      label: { zh: '评判模型', en: 'Judge model' },
      hint: modelFieldHint({ zh: '留空使用网关默认视觉模型', en: 'Leave empty to use the gateway default vision model' }),
    },
  ],
  run: runImageCompare,
}
