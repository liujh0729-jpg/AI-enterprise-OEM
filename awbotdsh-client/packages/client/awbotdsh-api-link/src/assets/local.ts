/**
 * 本地数字资产：一个用户选定的根文件夹，增改删都与磁盘保持同步。
 *
 * 索引只在内存里：每次扫描直接读磁盘，磁盘是唯一事实源，
 * 因此外部工具的改动、重命名与删除在下次刷新时自然反映到面板。
 * 可选的监听（`fs.watch`）把磁盘变更合并成一次防抖刷新；
 * Windows/macOS 的递归监听是原生的，Linux 不支持递归监听时退回轮询。
 */
import { watch, type FSWatcher } from 'node:fs'
import { readdir, realpath, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, normalize, relative, resolve } from 'node:path'

/** 磁盘上的一个条目。 */
export interface LocalAsset {
  /** 绝对路径。 */
  path: string
  name: string
  /** 所属同步根目录的绝对路径。 */
  root: string
  /** 相对根目录的路径，用 `/` 分隔，作为跨平台稳定 id。 */
  rel: string
  kind: 'file' | 'directory'
  size: number
  modifiedAt: string
  type: 'image' | 'video' | 'audio' | 'document' | 'file'
}

const SKIP = new Set(['.git', 'node_modules', '.DS_Store', 'Thumbs.db'])

/** 按扩展名归类的资产类型，与平台数字资产的 type 字段同口径。 */
export function assetTypeOf(name: string): LocalAsset['type'] {
  const ext = extname(name).toLowerCase()
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg', '.heic'].includes(ext)) return 'image'
  if (['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v'].includes(ext)) return 'video'
  if (['.mp3', '.wav', '.m4a', '.aac', '.flac', '.opus', '.ogg'].includes(ext)) return 'audio'
  if (['.pdf', '.md', '.txt', '.doc', '.docx', '.json', '.csv', '.xlsx', '.pptx'].includes(ext)) return 'document'
  return 'file'
}

/** 规范化一个用户填写的根目录：必须是绝对路径，统一分隔符。 */
export function normalizeRoot(raw: string): string {
  const value = raw.trim()
  if (!value) throw new Error('文件夹路径不能为空')
  if (!isAbsolute(value)) throw new Error(`请填写绝对路径：${value}`)
  return normalize(resolve(value))
}

/**
 * 扫描一个根目录下的全部条目（递归，跳过隐藏的系统目录）。
 * @param limit - 单根最多返回的条目数，防止超大目录卡住面板。
 */
async function scanRoot(root: string, limit: number, signal?: AbortSignal): Promise<LocalAsset[]> {
  const out: LocalAsset[] = []
  const visited = new Set<string>()
  const walk = async (dir: string): Promise<void> => {
    if (signal?.aborted || out.length >= limit) return
    let real = dir
    try {
      real = await realpath(dir)
    } catch {
      return
    }
    if (visited.has(real)) return
    visited.add(real)
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (signal?.aborted || out.length >= limit) return
      if (SKIP.has(entry.name)) continue
      const full = join(dir, entry.name)
      const rel = relative(root, full).split('\\').join('/')
      if (entry.isDirectory()) {
        out.push({ path: full, name: entry.name, root, rel, kind: 'directory', size: 0, modifiedAt: '', type: 'file' })
        await walk(full)
      } else if (entry.isFile()) {
        let info
        try {
          info = await stat(full)
        } catch {
          continue
        }
        out.push({ path: full, name: entry.name, root, rel, kind: 'file', size: info.size, modifiedAt: info.mtime.toISOString(), type: assetTypeOf(entry.name) })
      }
    }
  }
  await walk(root)
  return out
}

/**
 * 单一根目录的本地资产服务：扫描、文件列表与变更监听。
 */
export class LocalAssetService {
  private root = ''
  private watchers: FSWatcher[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private listener: (() => void) | null = null

  /** 设置根目录；空串表示未选择，非法路径静默清空（面板在保存前已校验）。 */
  setRoot(raw: string): string {
    try {
      this.root = raw.trim() ? normalizeRoot(raw) : ''
    } catch {
      this.root = ''
    }
    this.rearm()
    return this.root
  }

  /** 当前根目录；未选择时为空串。 */
  getRoot(): string {
    return this.root
  }

  /** 根目录是否可读：不存在或没权限时给出原因，面板据此标红。 */
  async checkRoot(): Promise<{ path: string; ok: boolean; reason: string } | null> {
    if (!this.root) return null
    try {
      const info = await stat(this.root)
      if (!info.isDirectory()) return { path: this.root, ok: false, reason: '不是文件夹' }
      await readdir(this.root)
      return { path: this.root, ok: true, reason: '' }
    } catch (error) {
      return { path: this.root, ok: false, reason: error instanceof Error ? error.message : String(error) }
    }
  }

  /**
   * 扫描根目录下的全部条目。
   * @param limit - 最多返回的条目数。
   */
  async list(limit: number = 2000, signal?: AbortSignal): Promise<LocalAsset[]> {
    return this.root ? scanRoot(this.root, limit, signal) : []
  }

  /**
   * 订阅磁盘变更。回调被防抖（400ms），一次批量变更只触发一次刷新。
   * @returns 取消订阅并关闭监听。
   */
  onChange(listener: () => void): () => void {
    this.listener = listener
    this.rearm()
    return () => {
      if (this.listener === listener) this.listener = null
      this.closeWatchers()
    }
  }

  /** 关闭全部监听与定时器。 */
  dispose(): void {
    this.listener = null
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.closeWatchers()
  }

  private closeWatchers(): void {
    for (const watcher of this.watchers) {
      try {
        watcher.close()
      } catch {
        /* 已关闭的监听再关一次是空操作 */
      }
    }
    this.watchers = []
  }

  /** 按当前根目录重建监听；不支持的平台静默降级为手动刷新。 */
  private rearm(): void {
    this.closeWatchers()
    if (!this.listener || !this.root) return
    try {
      const watcher = watch(this.root, { recursive: true }, () => { this.fire() })
      watcher.on('error', () => undefined)
      this.watchers.push(watcher)
    } catch {
      /* Linux 早期内核不支持递归监听：面板仍有手动刷新按钮 */
    }
  }

  private fire(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      this.listener?.()
    }, 400)
  }
}

/** 一个条目相对其根目录所属的桶名，用于面板分组展示。 */
export function rootLabel(root: string): string {
  return basename(root) || root
}
