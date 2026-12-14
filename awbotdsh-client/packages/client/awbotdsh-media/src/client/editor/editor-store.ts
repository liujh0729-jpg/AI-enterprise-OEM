/**
 * 图片编辑器的文档/视图状态所有者。
 *
 * 这里只保存“用户正在编辑什么、看到哪里”的共享状态：文档、活动图层（在文档内）、
 * 选区、视图（缩放/平移）与撤销历史。它是 React 无关的裸快照源，组件通过
 * `editor-store-hooks` 的 hook 订阅；画布绘制等同步读取走 `getDocument()` /
 * `getView()` / `getSelection()`，与之前 `useRef` 镜像的行为一致。
 *
 * 组件自己的面板、草稿、对话框等局部状态不进入本 store。
 */
import { cloneDoc } from './types.js'
import type { EditorDoc, Selection, ViewState } from './types.js'

/** 撤销栈上限，与拆分前 `ImageEditor` 的 24 步一致。 */
export const EDITOR_HISTORY_LIMIT = 24

export const DEFAULT_EDITOR_VIEW: ViewState = { zoom: 1, panX: 0, panY: 0 }

export interface EditorStoreSnapshot {
  readonly document: EditorDoc | null
  readonly view: ViewState
  readonly selection: Selection | null
  /** 当前历史游标；无历史时为 -1。 */
  readonly historyIndex: number
  readonly historyLength: number
  readonly canUndo: boolean
  readonly canRedo: boolean
  /**
   * 自文档打开（或最近一次 `resetHistory`）后是否已有已提交的编辑。
   * 由历史游标推导：游标为 0 表示仍是打开时的快照。
   */
  readonly dirty: boolean
  /** 每次发布递增，供外部断言“确实发生过一次变更”。 */
  readonly revision: number
}

export interface EditorStore {
  /** 稳定的快照源：同一引用直到下一次发布。 */
  getSnapshot(): EditorStoreSnapshot
  subscribe(listener: () => void): () => void

  getDocument(): EditorDoc | null
  getView(): ViewState
  getSelection(): Selection | null
  canUndo(): boolean
  canRedo(): boolean
  /** 历史条目（浅拷贝数组；快照本身仍归 store 所有）。 */
  getHistory(): readonly EditorDoc[]

  /** 写入文档但不入历史（导入、撤销回放、图层内联编辑等由调用方决定是否提交）。 */
  setDocument(next: EditorDoc | null): void
  /** 基于当前文档做函数式更新；没有文档时不做任何事。 */
  updateDocument(updater: (current: EditorDoc) => EditorDoc): void
  setView(next: ViewState): void
  patchView(partial: Partial<ViewState>): void
  setSelection(next: Selection | null): void

  /** 把快照压入历史，作为一次可撤销的编辑。 */
  commit(snapshot: EditorDoc): void
  /** 重开/切换文档：历史只保留这一份快照。传入 null 清空历史。 */
  resetHistory(snapshot?: EditorDoc | null): void
  /** 历史前进/后退；返回是否真的切换了文档。 */
  undo(): boolean
  redo(): boolean

  /** 把多次变更合并为一次通知；异常也会在 finally 中结算。 */
  transaction<T>(run: () => T): T
}

export interface EditorStoreInit {
  document?: EditorDoc | null
  view?: ViewState
  selection?: Selection | null
}

export function createEditorStore(init: EditorStoreInit = {}): EditorStore {
  let document: EditorDoc | null = init.document ?? null
  let view: ViewState = init.view ?? DEFAULT_EDITOR_VIEW
  let selection: Selection | null = init.selection ?? null
  let history: EditorDoc[] = document ? [cloneDoc(document)] : []
  let historyIndex = document ? 0 : -1
  let revision = 0
  let batchDepth = 0
  let batched = false
  const listeners = new Set<() => void>()
  let snapshot = buildSnapshot()

  function buildSnapshot(): EditorStoreSnapshot {
    return {
      document,
      view,
      selection,
      historyIndex,
      historyLength: history.length,
      canUndo: historyIndex > 0,
      canRedo: historyIndex >= 0 && historyIndex < history.length - 1,
      dirty: historyIndex > 0,
      revision,
    }
  }

  function flush(): void {
    snapshot = buildSnapshot()
    for (const listener of [...listeners]) listener()
  }

  function publish(): void {
    revision += 1
    if (batchDepth > 0) {
      batched = true
      return
    }
    flush()
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getDocument: () => document,
    getView: () => view,
    getSelection: () => selection,
    canUndo: () => historyIndex > 0,
    canRedo: () => historyIndex >= 0 && historyIndex < history.length - 1,
    getHistory: () => history.slice(),

    setDocument(next) {
      document = next
      publish()
    },
    updateDocument(updater) {
      if (!document) return
      document = updater(document)
      publish()
    },
    setView(next) {
      view = next
      publish()
    },
    patchView(partial) {
      view = { ...view, ...partial }
      publish()
    },
    setSelection(next) {
      selection = next
      publish()
    },

    commit(snapshotToPush) {
      const items = history.slice(0, historyIndex + 1)
      items.push(cloneDoc(snapshotToPush))
      if (items.length > EDITOR_HISTORY_LIMIT) items.shift()
      history = items
      historyIndex = items.length - 1
      publish()
    },
    resetHistory(snapshotToReset) {
      if (snapshotToReset) {
        history = [cloneDoc(snapshotToReset)]
        historyIndex = 0
      } else {
        history = []
        historyIndex = -1
      }
      publish()
    },
    undo() {
      if (historyIndex <= 0) return false
      const target = history[historyIndex - 1]
      if (!target) return false
      historyIndex -= 1
      document = cloneDoc(target)
      publish()
      return true
    },
    redo() {
      if (historyIndex < 0 || historyIndex >= history.length - 1) return false
      const target = history[historyIndex + 1]
      if (!target) return false
      historyIndex += 1
      document = cloneDoc(target)
      publish()
      return true
    },

    transaction(run) {
      batchDepth += 1
      try {
        return run()
      } finally {
        batchDepth -= 1
        if (batchDepth === 0 && batched) {
          batched = false
          // revision 已在每次 publish 中递增，flush 只需重建快照并通知一次。
          flush()
        }
      }
    },
  }
}
