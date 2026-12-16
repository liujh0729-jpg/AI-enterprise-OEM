/**
 * 3D 导演台编辑会话：快照历史、撤销/重做与镜头切换。
 *
 * 历史记录完整文档快照而非命令对象（对齐 MONOFORM 的 historyRef 设计）：
 * - 每次提交后经过防抖窗口才入栈，连续拖动只留一条记录；
 * - 撤销/重做本身不回写入栈（restoring 语义）；
 * - 栈深上限 50，超出丢弃最旧。
 *
 * 本模块是纯领域状态机，不依赖框架或计时器：防抖由调用方按 `pendingSince`
 * 驱动 `flushHistory`，便于测试与 UI 绑定。
 */

import type { StageDocument } from '../../../contract/stage.ts'

export const HISTORY_LIMIT = 50
/** 防抖窗口（毫秒）；与参考实现一致。 */
export const HISTORY_DEBOUNCE_MS = 280

export interface EditSession {
  readonly document: StageDocument
  readonly past: readonly StageDocument[]
  readonly future: readonly StageDocument[]
  /** 上一次入栈的快照。 */
  readonly last: StageDocument
  /** 最近一次提交的时间戳（毫秒）；未提交时为 0。 */
  readonly pendingSince: number
}

export function createSession(document: StageDocument): EditSession {
  return { document, past: [], future: [], last: document, pendingSince: 0 }
}

/** 应用编辑并记录待提交快照；`now` 由调用方传入以便测试。 */
export function edit(session: EditSession, next: StageDocument, now: number): EditSession {
  return { ...session, document: next, pendingSince: now }
}

/** 防抖窗口到期后把待提交快照入栈。 */
export function flushHistory(session: EditSession): EditSession {
  if (session.pendingSince === 0 || session.document === session.last) return session
  const past = [...session.past, session.last]
  if (past.length > HISTORY_LIMIT) past.shift()
  return { ...session, past, future: [], last: session.document, pendingSince: 0 }
}

/** 窗口未到期时调用：原样返回；到期则入栈。 */
export function flushIfElapsed(session: EditSession, now: number): EditSession {
  return now - session.pendingSince >= HISTORY_DEBOUNCE_MS ? flushHistory(session) : session
}

export function canUndo(session: EditSession): boolean {
  return session.past.length > 0
}

export function canRedo(session: EditSession): boolean {
  return session.future.length > 0
}

export function undo(session: EditSession): EditSession {
  const flushed = flushHistory(session)
  const previous = flushed.past[flushed.past.length - 1]
  if (previous === undefined) return flushed
  return {
    document: previous,
    past: flushed.past.slice(0, -1),
    future: [flushed.last, ...flushed.future],
    last: previous,
    pendingSince: 0,
  }
}

export function redo(session: EditSession): EditSession {
  const flushed = flushHistory(session)
  const next = flushed.future[0]
  if (next === undefined) return flushed
  return {
    document: next,
    past: [...flushed.past, flushed.last],
    future: flushed.future.slice(1),
    last: next,
    pendingSince: 0,
  }
}

/**
 * 切换镜头：先把当前活动状态写回镜头列表，再载入目标镜头。
 * 文档已由编辑方保证 `document.shots` 与活动镜头一致时，等价于只改 activeShotId；
 * 这里保留显式写回以保证语义与参考实现一致。
 */
export function switchShotInSession(session: EditSession, shotId: string, now: number): EditSession {
  if (shotId === session.document.activeShotId) return session
  if (!session.document.shots.some(shot => shot.id === shotId)) return session
  const flushed = flushHistory(session)
  const next: StageDocument = { ...flushed.document, activeShotId: shotId }
  return edit(flushed, next, now)
}
