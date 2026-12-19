/**
 * 桌面软件 harness 的共享会话层：把「一个应用的项目文档」包成可撤销、可自动保存、
 * 可加锁持久化的会话。
 *
 * 设计取自 CLI-Anything（Apache-2.0，HKUDS）各 harness 的通用约定，重写为 TypeScript：
 * - 项目状态是一份 JSON 文档，由领域模块修改，后端只负责渲染/导出；
 * - 每次修改进撤销栈（深度上限），`undo` / `redo` 返回新文档；
 * - 保存是原子的加锁写入：先写临时文件再改名，进程内按路径串行；
 * - 未修改时不写盘，避免无意义的时间戳变化。
 *
 * @module harness/session
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** 默认撤销栈深度（与上游的 50 步一致）。 */
export const DEFAULT_UNDO_DEPTH = 50

/** 会话选项。 */
export interface HarnessSessionOptions<Doc> {
  /** 文档路径；省略时为纯内存会话（不自动保存）。 */
  readonly path?: string
  /** 撤销栈深度，默认 {@link DEFAULT_UNDO_DEPTH}。 */
  readonly undoDepth?: number
  /** 读盘后的形状校验；失败抛出可读错误。 */
  readonly validate?: (value: unknown) => Doc
  /** 保存后的回调（例如刷新界面）。 */
  readonly onSave?: (doc: Doc) => void
}

/** 一次修改的结果。 */
export interface HarnessEdit<Doc> {
  readonly before: Doc
  readonly after: Doc
  /** 修改是否真的改变了文档（深比较）。 */
  readonly changed: boolean
}

/** 会话状态视图。 */
export interface HarnessSessionState {
  readonly path?: string
  readonly dirty: boolean
  readonly canUndo: boolean
  readonly canRedo: boolean
  readonly undoDepth: number
}

/** 结构化比较：只比较 JSON 可表达的值（项目文档本来就是 JSON）。 */
function jsonEqual (left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) return false
  if (Array.isArray(left) !== Array.isArray(right)) return false
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => jsonEqual(item, right[index]))
  }
  const leftRecord = left as Record<string, unknown>
  const rightRecord = right as Record<string, unknown>
  const keys = Object.keys(leftRecord)
  return keys.length === Object.keys(rightRecord).length &&
    keys.every(key => Object.hasOwn(rightRecord, key) && jsonEqual(leftRecord[key], rightRecord[key]))
}

/**
 * 一个项目的 harness 会话。
 *
 * 撤销栈存的是「修改前的整个文档」：项目文档都不大，整份快照比差分更简单、更不会出错。
 */
export class HarnessSession<Doc> {
  private doc: Doc
  private saved: Doc
  private readonly undoStack: Doc[] = []
  private readonly redoStack: Doc[] = []
  private readonly path: string | undefined
  private readonly undoDepth: number
  private readonly onSave: ((doc: Doc) => void) | undefined
  /** 同一路径的写盘串行队列：两次快速保存不会交错。 */
  private writeTail: Promise<void> = Promise.resolve()

  private constructor (doc: Doc, options: HarnessSessionOptions<Doc>) {
    this.doc = doc
    this.saved = doc
    this.path = options.path
    this.undoDepth = Math.max(1, options.undoDepth ?? DEFAULT_UNDO_DEPTH)
    this.onSave = options.onSave
  }

  /**
   * 新建一个空会话。
   * @param initial - 初始文档。
   * @param options - 撤销深度与自动保存位置。
   */
  static create<Doc> (initial: Doc, options: HarnessSessionOptions<Doc> = {}): HarnessSession<Doc> {
    return new HarnessSession(structuredClone(initial), options)
  }

  /**
   * 从磁盘打开；文件不存在时以 `initial` 开始一个新的未修改会话。
   * @param path - 文档路径。
   * @param initial - 文件不存在时的初始文档。
   * @param options - 形状校验、撤销深度与保存回调。
   */
  static async open<Doc> (path: string, initial: Doc, options: Omit<HarnessSessionOptions<Doc>, 'path'> = {}): Promise<HarnessSession<Doc>> {
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new HarnessSession(structuredClone(initial), { ...options, path })
      throw error
    }
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch { throw new Error(`项目文件不是合法 JSON：${path}`) }
    const doc = options.validate === undefined ? parsed as Doc : options.validate(parsed)
    const session = new HarnessSession(doc, { ...options, path })
    // 打开即视为已保存：刚读入的内容不是未保存的修改。
    session.saved = session.doc
    return session
  }

  /** 当前文档（只读视图；修改请走 {@link edit}）。 */
  get current (): Doc { return this.doc }

  /** 会话状态。 */
  state (): HarnessSessionState {
    return {
      ...this.path === undefined ? {} : { path: this.path },
      dirty: !jsonEqual(this.doc, this.saved),
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoDepth: this.undoDepth,
    }
  }

  /**
   * 对文档做一次修改：只有真的改变了内容才进撤销栈。
   * @param change - 拿到文档副本并就地修改（或其返回新文档）。
   * @returns 修改前后的文档与是否变化。
   */
  edit (change: (draft: Doc) => Doc | void): HarnessEdit<Doc> {
    const before = this.doc
    const draft = structuredClone(before)
    const returned = change(draft)
    const after = returned === undefined ? draft : returned
    const changed = !jsonEqual(before, after)
    if (changed) {
      this.undoStack.push(before)
      if (this.undoStack.length > this.undoDepth) this.undoStack.shift()
      this.redoStack.length = 0
      this.doc = after
    }
    return { before, after: this.doc, changed }
  }

  /**
   * 撤销一步。
   * @returns 撤销后的文档；没有可撤销的步骤时为 undefined。
   */
  undo (): Doc | undefined {
    const previous = this.undoStack.pop()
    if (previous === undefined) return undefined
    this.redoStack.push(this.doc)
    this.doc = previous
    return this.doc
  }

  /**
   * 重做一步。
   * @returns 重做后的文档；没有可重做的步骤时为 undefined。
   */
  redo (): Doc | undefined {
    const next = this.redoStack.pop()
    if (next === undefined) return undefined
    this.undoStack.push(this.doc)
    this.doc = next
    return this.doc
  }

  /**
   * 保存（未修改时不写盘）。
   * @returns 是否真的写入了文件；纯内存会话（无路径）总为 false。
   */
  async save (): Promise<boolean> {
    if (this.path === undefined || jsonEqual(this.doc, this.saved)) return false
    const target = this.path
    const snapshot = structuredClone(this.doc)
    const write = async (): Promise<void> => {
      await mkdir(dirname(target), { recursive: true })
      // 原子写：临时文件 + 改名，崩溃时不会留下半个 JSON。
      const temporary = `${target}.${String(process.pid)}.tmp`
      await writeFile(temporary, JSON.stringify(snapshot, null, 2) + '\n', 'utf8')
      await rename(temporary, target)
    }
    this.writeTail = this.writeTail.then(write, write)
    await this.writeTail
    this.saved = snapshot
    this.onSave?.(snapshot)
    return true
  }
}
