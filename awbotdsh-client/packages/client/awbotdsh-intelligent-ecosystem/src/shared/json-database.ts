/**
 * 本插件共享的单文件 JSON 库：初始化、串行写事务、原子落盘。
 *
 * 五个本地域（标书 / PPT / Word / Excel / 编程卡片）原先各自实现同一套
 * init / queue / mutate / persist；这里收成一处，行为保持一致：
 * - 只有「文件不存在」或「内容不是 JSON」才按空库初始化，其它读失败上抛，绝不清库；
 * - 每次写入复制一份草稿、串行执行、落盘成功后才替换内存。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/shared/json-database
 */
import { readFile } from 'node:fs/promises'
import { isMissingOrInvalidJson, writeJsonFile } from './json-store.ts'

export interface JsonDatabaseOptions<T> {
  /** 库文件的绝对路径。 */
  file: string
  /** 库名；`get()` 在未初始化时抛出「<label>尚未初始化」。 */
  label: string
  /** 空库工厂：每次调用返回全新对象。 */
  empty(): T
  /** 把磁盘上的 JSON 归一化成库模型，非法记录在这里被丢弃。 */
  normalize(raw: unknown): T
  /** 落盘前对草稿的裁剪（例如只保留最近 N 条）；实现直接就地修改草稿。 */
  cap?(db: T): void
  /** 加载成功后的修补（例如把中断的进行中记录标记为失败）；返回 true 表示需要立刻落盘。 */
  afterLoad?(db: T): boolean
  /** 文件缺失或不是 JSON 时的清理钩子（例如把损坏文件改名留档），之后写空库。 */
  onCorrupt?(error: unknown): void | Promise<void>
}

/**
 * 单文件 JSON 库：一个文件、一条串行写队列。
 * @typeParam T 库模型（必须可被 structuredClone）。
 */
export class JsonDatabase<T> {
  private data: T | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly options: JsonDatabaseOptions<T>) {}

  /**
   * 读取库文件。缺失或不是 JSON 时重建空库并落盘；
   * 权限、占用等其它读失败直接上抛，不覆盖已有数据。
   */
  async init(): Promise<void> {
    try {
      const raw: unknown = JSON.parse(await readFile(this.options.file, 'utf8'))
      const data = this.options.normalize(raw)
      this.data = data
      if (this.options.afterLoad?.(data) === true) await this.persist(data)
    } catch (error) {
      if (!isMissingOrInvalidJson(error)) throw error
      await this.options.onCorrupt?.(error)
      this.data = this.options.empty()
      await this.persist(this.data)
    }
  }

  /** 当前库模型（只读视图；改写请走 `mutate`）。 */
  get(): T {
    if (!this.data) throw new Error(`${this.options.label}尚未初始化`)
    return this.data
  }

  /**
   * 串行写事务：在草稿副本上执行 `work`，裁剪后原子落盘，成功才替换内存。
   * `work` 抛错时草稿丢弃，已有数据保持不变。
   * @param work 修改草稿并返回调用方要的结果。
   * @returns `work` 的返回值。
   */
  mutate<R>(work: (db: T) => R): Promise<R> {
    const task = this.queue.then(async () => {
      const draft = structuredClone(this.get())
      const result = work(draft)
      this.options.cap?.(draft)
      await this.persist(draft)
      this.data = draft
      return result
    })
    this.queue = task.then(() => undefined, () => undefined)
    return task
  }

  /** 原子写入给定模型；不改变内存中的当前模型。 */
  async persist(value: T): Promise<void> {
    await writeJsonFile(this.options.file, value)
  }
}
