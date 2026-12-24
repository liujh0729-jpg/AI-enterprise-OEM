/**
 * AI Agent 的剪辑操作语义：把模型输出的操作列表应用到剪辑文档上。
 *
 * 操作是一组受限动作（seek/move/trim/speed/volume/rename/remove/ripple/split/addTrack），
 * 只作用于文档里已有的片段或轨道，不凭空造素材；每条操作独立 try/catch，
 * 一条失败不影响其余，失败原因一并返回给用户。
 */
import type { EditorDocument } from './editor-core.js'
import {
  addTrack,
  moveClip,
  removeClip,
  rippleDelete,
  seek,
  splitClip,
  updateClip,
} from './editor-core.js'

/** 模型可下发的一条操作；字段按 action 取用，非法值在应用时被忽略或抛错。 */
export interface AgentOp {
  readonly action?: string
  readonly clipId?: string
  readonly trackId?: string
  readonly startUs?: number
  readonly durationUs?: number
  readonly positionUs?: number
  readonly speed?: number
  readonly volume?: number
  readonly name?: string
  readonly kind?: string
}

/** 一条操作的应用结果。 */
export interface AgentOpResult {
  readonly action: string
  readonly ok: boolean
  readonly reason?: string
}

/** 操作白名单：模型给了别的 action 一律不执行。 */
export const AGENT_ACTIONS = ['seek', 'move', 'trim', 'speed', 'volume', 'rename', 'remove', 'ripple', 'split', 'addTrack'] as const

/**
 * 依次应用操作。
 * @param document - 起始文档。
 * @param ops - 模型给出的操作列表；非对象项与未知 action 被跳过并记为失败。
 * @returns 新文档（未成功任何操作时原样返回）与逐条结果。
 */
export function applyAgentOps(document: EditorDocument, ops: readonly unknown[]): { document: EditorDocument; results: AgentOpResult[] } {
  let current = document
  const results: AgentOpResult[] = []
  for (const raw of ops) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue
    const op = raw as AgentOp
    const action = typeof op.action === 'string' ? op.action : ''
    if (!(AGENT_ACTIONS as readonly string[]).includes(action)) {
      results.push({ action: action || '?', ok: false, reason: '不支持的操作' })
      continue
    }
    const clipId = typeof op.clipId === 'string' ? op.clipId : ''
    try {
      if (action === 'seek') current = seek(current, Number(op.positionUs))
      else if (action === 'move') {
        const clip = current.clips.find(item => item.id === clipId)
        if (clip === undefined) throw new Error(`片段 ${clipId} 不存在`)
        current = moveClip(current, clipId, typeof op.trackId === 'string' && op.trackId !== '' ? op.trackId : clip.trackId, Number(op.startUs))
      } else if (action === 'trim') current = updateClip(current, clipId, { durationUs: Math.max(100_000, Number(op.durationUs)) })
      else if (action === 'speed') current = updateClip(current, clipId, { speed: Number(op.speed) })
      else if (action === 'volume') current = updateClip(current, clipId, { volume: Number(op.volume) })
      else if (action === 'rename') current = updateClip(current, clipId, { name: String(op.name ?? '片段') })
      else if (action === 'remove') current = removeClip(current, clipId)
      else if (action === 'ripple') current = rippleDelete(current, clipId)
      else if (action === 'split') current = splitClip(current, clipId, Number(op.positionUs ?? current.playheadUs))
      else if (action === 'addTrack') current = addTrack(current, op.kind === 'audio' ? 'audio' : 'video')
      results.push({ action, ok: true })
    } catch (error) {
      results.push({ action, ok: false, reason: error instanceof Error ? error.message : String(error) })
    }
  }
  return { document: current, results }
}
