/**
 * 下载任务：流式下载（进度 / 速度 / ETA）、暂停、取消、重试与失败分类；
 * 文件写入数字资产本地仓库。
 *
 * 移植自 res-downloader 的 downloader.go 与 Videdown 的 yt-dlp 进度模型，只保留纯逻辑：
 * 出站请求走全局 fetch（统一出口），落盘走 HubDeps.saveAsset，不写浏览器下载目录。
 * 分片（Range）策略保留为 planChunks，供支持 Range 的源后续启用。
 */
import type { HubDeps, HubModule } from './hub.ts'
import type { HubDownloadTask } from './hub-store.ts'
import { downloadHls } from './hub-hls.ts'

/** 下载时不透传的请求头（逐跳头与长度头由客户端重算）。 */
export const FORBIDDEN_DOWNLOAD_HEADERS = new Set([
  'host', 'content-length', 'connection', 'transfer-encoding', 'keep-alive', 'proxy-authorization',
  'te', 'trailer', 'upgrade', 'accept-encoding',
])

/** 允许从原页面请求透传的头（其余一律丢弃）。 */
export const PASS_HEADERS = ['referer', 'origin', 'cookie', 'authorization', 'user-agent', 'accept', 'accept-language']

/** 按白名单过滤原请求头。 */
export function safeHeaders (raw: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!raw) return out
  for (const [key, value] of Object.entries(raw)) {
    const name = key.toLowerCase()
    if (FORBIDDEN_DOWNLOAD_HEADERS.has(name)) continue
    if (PASS_HEADERS.includes(name) || name.startsWith('x-')) out[key] = value
  }
  return out
}

/** 把总量按并发均分成 [start, end] 区间（含首尾字节）。 */
export function planChunks (total: number, concurrency: number): Array<{ start: number; end: number }> {
  if (!Number.isFinite(total) || total <= 0) return []
  const count = Math.max(1, Math.min(32, Math.floor(concurrency) || 4))
  const size = Math.ceil(total / count)
  const chunks: Array<{ start: number; end: number }> = []
  for (let start = 0; start < total; start += size) chunks.push({ start, end: Math.min(total - 1, start + size - 1) })
  return chunks
}

export function formatSpeed (bytesPerSecond: number): string {
  const value = Math.max(0, Number(bytesPerSecond) || 0)
  if (value >= 1024 * 1024) return (value / 1024 / 1024).toFixed(1) + ' MB/s'
  if (value >= 1024) return (value / 1024).toFixed(1) + ' KB/s'
  return Math.round(value) + ' B/s'
}

export function formatEta (seconds: number): string {
  const value = Math.max(0, Math.round(Number(seconds) || 0))
  if (value >= 3600) return Math.floor(value / 3600) + 'h' + Math.floor(value % 3600 / 60) + 'm'
  if (value >= 60) return Math.floor(value / 60) + 'm' + (value % 60) + 's'
  return value + 's'
}

/** 失败原因归类，给出可行动提示。 */
export function classifyDownloadError (message: string, status?: number): string {
  const text = String(message || '')
  if (status === 401 || status === 403 || /需要登录|login required|unauthorized/i.test(text)) return '需要登录：请在内置浏览器登录该平台后再试'
  if (status === 429 || /too many requests|频繁/i.test(text)) return '请求过于频繁（429）：稍后再试'
  if (/ENOSPC|no space/i.test(text)) return '磁盘空间不足'
  if (/ETIMEDOUT|timeout|超时/i.test(text)) return '网络超时：请检查网络或稍后重试'
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(text)) return '无法解析域名：请检查网络'
  if (status !== undefined && status >= 400) return `服务器返回 HTTP ${status}`
  if (/已取消/.test(text)) return '已取消'
  return text || '下载失败'
}

/** 拼接多个字节块。 */
export function concatBytes (parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) { out.set(part, offset); offset += part.length }
  return out
}

export function suffixOf (url: string): string {
  const ext = /\.([a-z0-9]{2,5})(?:\?|#|$)/i.exec(url)?.[1]
  return ext ? '.' + ext.toLowerCase() : ''
}

export function fileNameSafe (value: string): string {
  return value.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').slice(0, 120) || 'resource'
}

export function createDownloadTaskModule (): HubModule {
  /** 运行中任务的取消句柄：暂停或取消时 abort。 */
  const runs = new Map<number, AbortController>()
  /** 同一时间最多 2 个下载，其余按提交顺序排队，避免批量下载同时抢带宽。 */
  let active = 0
  const waiting: Array<() => void> = []
  const schedule = (): void => {
    if (active >= 2) return
    const next = waiting.shift()
    if (!next) return
    active += 1
    next()
  }
  const enqueue = (deps: HubDeps, id: number): void => {
    const start = (): void => {
      void runTask(deps, runs, id).finally(() => { active -= 1; schedule() })
    }
    waiting.push(start)
    schedule()
  }
  return {
    name: 'download-task',
    actions: ['dl'],
    read: async (deps, action, query) => {
      if (action !== 'dl') throw new Error('接口不存在')
      const db = deps.store.snapshot()
      const status = query.get('status') || ''
      return {
        tasks: db.downloadTasks.filter(item => !status || item.status === status).slice(-100).reverse(),
        running: db.downloadTasks.filter(item => item.status === 'RUNNING' || item.status === 'WAITING').length,
      }
    },
    write: async (deps, action, body) => {
      if (action === 'dl/start') {
        const ids = Array.isArray(body.ids) ? body.ids.map(Number) : []
        if (!ids.length) throw new Error('请选择需要下载的资源')
        if (!(await deps.assetRoot().catch(() => ''))) throw new Error('请先到数字资产设置里选择本地仓库目录')
        const targets = deps.store.snapshot().sniffed.filter(item => ids.includes(item.id))
        if (!targets.length) throw new Error('所选资源不存在')
        const downloadable = targets.filter(item => item.type !== 'live')
        if (!downloadable.length) throw new Error('直播流暂不支持下载：请复制链接后使用其它工具录制')
        const created = await deps.store.mutate((state) => {
          const rows: number[] = []
          for (const target of downloadable) {
            const id = deps.store.nextId(state, 'downloadTasks')
            state.downloadTasks.push({
              id, resourceIds: [target.id], title: target.description, url: target.url, status: 'WAITING',
              progress: 0, received: 0, total: 0, speed: 0, eta: 0, error: '', localPath: '',
              createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
            })
            target.status = 'QUEUED'
            target.taskId = id
            rows.push(id)
          }
          return rows
        })
        for (const id of created) enqueue(deps, id)
        return { tasks: created, skipped: targets.length - downloadable.length }
      }
      if (action === 'dl/pause' || action === 'dl/cancel') {
        const id = Number(body.id || 0)
        runs.get(id)?.abort()
        return deps.store.mutate((db) => {
          const task = db.downloadTasks.find(item => item.id === id)
          if (task && task.status !== 'DONE') task.status = action === 'dl/pause' ? 'PAUSED' : 'CANCELLED'
          return { id, status: task?.status || '' }
        })
      }
      if (action === 'dl/delete') {
        const ids = Array.isArray(body.ids) ? body.ids.map(Number) : [Number(body.id || 0)]
        return deps.store.mutate((db) => {
          const running = db.downloadTasks.filter(item => ids.includes(item.id) && (item.status === 'RUNNING' || item.status === 'WAITING'))
          if (running.length) throw new Error('运行中任务无法删除：请先取消')
          db.downloadTasks = db.downloadTasks.filter(item => !ids.includes(item.id))
          return { deleted: ids.length }
        })
      }
      if (action === 'dl/clear') {
        return deps.store.mutate((db) => {
          const before = db.downloadTasks.length
          db.downloadTasks = db.downloadTasks.filter(item => item.status === 'RUNNING' || item.status === 'WAITING')
          return { cleared: before - db.downloadTasks.length }
        })
      }
      if (action === 'dl/retry') {
        const id = Number(body.id || 0)
        const task = deps.store.snapshot().downloadTasks.find(item => item.id === id)
        if (!task) throw new Error('任务不存在')
        await deps.store.mutate((db) => {
          const row = db.downloadTasks.find(item => item.id === id)
          if (row) { row.status = 'WAITING'; row.error = ''; row.progress = 0; row.received = 0 }
        })
        enqueue(deps, id)
        return { id, status: 'WAITING' }
      }
      throw new Error('接口不存在')
    },
  }
}

/** 执行一个下载任务：流式读取 → 进度写回 → 写入数字资产仓库。 */
async function runTask (deps: HubDeps, runs: Map<number, AbortController>, id: number): Promise<void> {
  const task = deps.store.snapshot().downloadTasks.find(item => item.id === id)
  if (!task) return
  const controller = new AbortController()
  runs.set(id, controller)
  const patch = (value: Partial<HubDownloadTask>): Promise<void> => deps.store.mutate((db) => {
    const row = db.downloadTasks.find(item => item.id === id)
    if (row) Object.assign(row, value, { updatedAt: new Date().toISOString() })
  })
  try {
    await patch({ status: 'RUNNING' })
    const isHls = /\.m3u8(\?|#|$)/i.test(task.url) || (deps.store.snapshot().sniffed.find(item => task.resourceIds.includes(item.id))?.type === 'm3u8')
    if (isHls) {
      // m3u8：解析分片并并发拉取合并（含 AES-128 解密），完成后统一写入数字资产仓库。
      await patch({ status: 'MERGING' })
      const hls = await downloadHls(task.url, {
        signal: controller.signal,
        onProgress: (done, total) => {
          void patch({ progress: Math.min(99, Math.round(done / total * 100)), received: done, total })
        },
      })
      const name = fileNameSafe(task.title || 'stream') + '.ts'
      const localPath = await deps.saveAsset(name, hls.bytes)
      await patch({ status: 'DONE', progress: 100, localPath, received: hls.bytes.length, total: hls.bytes.length })
      await deps.store.mutate((db) => {
        for (const resourceId of task.resourceIds) {
          const resource = db.sniffed.find(item => item.id === resourceId)
          if (resource) { resource.status = 'DONE'; resource.localPath = localPath; resource.size = hls.bytes.length }
        }
      })
      return
    }
    const response = await fetch(task.url, { signal: controller.signal })
    if (!response.ok) throw new Error(classifyDownloadError('', response.status))
    const total = Number(response.headers.get('content-length') || 0)
    const parts: Uint8Array[] = []
    let received = 0
    const started = Date.now()
    const reader = response.body?.getReader()
    if (!reader) throw new Error('响应没有可读的正文')
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      parts.push(value)
      received += value.length
      const elapsed = Math.max(0.5, (Date.now() - started) / 1000)
      const speed = received / elapsed
      await patch({
        received, total, speed,
        eta: speed > 0 && total > received ? (total - received) / speed : 0,
        progress: total ? Math.min(99, Math.round(received / total * 100)) : 99,
      })
      if (controller.signal.aborted) break
    }
    if (controller.signal.aborted) {
      const latest = deps.store.snapshot().downloadTasks.find(item => item.id === id)
      await patch({ status: latest?.status === 'PAUSED' ? 'PAUSED' : 'CANCELLED', error: '已取消' })
      return
    }
    const bytes = concatBytes(parts)
    const name = fileNameSafe(task.title || 'resource') + suffixOf(task.url)
    const localPath = await deps.saveAsset(name, bytes)
    await patch({ status: 'DONE', progress: 100, localPath, received: bytes.length, total: total || bytes.length })
    await deps.store.mutate((db) => {
      for (const resourceId of task.resourceIds) {
        const resource = db.sniffed.find(item => item.id === resourceId)
        if (resource) { resource.status = 'DONE'; resource.localPath = localPath; resource.size = bytes.length }
      }
    })
  } catch (error) {
    const latest = deps.store.snapshot().downloadTasks.find(item => item.id === id)
    const message = controller.signal.aborted ? '已取消' : classifyDownloadError(error instanceof Error ? error.message : String(error))
    await patch({ status: controller.signal.aborted && latest?.status === 'PAUSED' ? 'PAUSED' : controller.signal.aborted ? 'CANCELLED' : 'FAILED', error: message })
  } finally {
    runs.delete(id)
  }
}
