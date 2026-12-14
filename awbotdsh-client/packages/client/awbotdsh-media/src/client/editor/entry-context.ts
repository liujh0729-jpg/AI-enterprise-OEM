/**
 * 画布 → 图片编辑器的入口上下文。
 *
 * 面板（`panel/*.js`，运行在与宿主同源的 `/drama` iframe 里）在发送
 * `awbotdsh-media:open-image-editor` 之前，把目标项目与可选图片相对路径写进
 * localStorage；编辑器挂载时读取并删除，因此一次点击只导入一次。消息本身不带
 * 字段（见 `src/client/protocol.ts`），存储键是两个方向唯一共享的事实，改动时
 * 必须同步 `panel/events.js` 里的同名常量。
 */

/** localStorage 键；与 `panel/events.js` 的 `IMAGE_EDITOR_ENTRY_KEY` 一致。 */
export const IMAGE_EDITOR_ENTRY_KEY = 'awbotdsh-media:image-editor-entry'

/** 入口上下文的有效期：超过后视为过期，避免下次打开编辑器误导入旧图片。 */
export const IMAGE_EDITOR_ENTRY_TTL_MS = 10 * 60 * 1000

/** 一次「在图片编辑器中打开」携带的项目与图片。 */
export interface ImageEditorEntry {
  /** 目标创作项目；空串表示没有项目上下文（保持空编辑器）。 */
  readonly projectId: string
  /** 项目内的图片相对路径；空串表示只切到该项目，不自动导入。 */
  readonly relative: string
  /** 写入时间（毫秒），用于过期判断。 */
  readonly at: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** 统一分隔符并去掉前导斜杠，和项目资产接口的路径写法保持一致。 */
function normalizeRelative(value: unknown): string {
  return text(value).replace(/\\/g, '/').replace(/^\/+/, '')
}

/**
 * 校验存储里读到的原始值。
 * @param raw - 已解析的 JSON（或任意值）。
 * @param now - 当前时间，便于测试过期。
 * @returns 合法且未过期的入口，否则 null。
 */
export function parseImageEditorEntry(raw: unknown, now = Date.now()): ImageEditorEntry | null {
  if (!isRecord(raw)) return null
  const projectId = text(raw.projectId)
  if (!projectId) return null
  const at = typeof raw.at === 'number' && Number.isFinite(raw.at) ? raw.at : 0
  if (at <= 0 || now - at > IMAGE_EDITOR_ENTRY_TTL_MS) return null
  return { projectId, relative: normalizeRelative(raw.relative), at }
}

function defaultStorage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage
  } catch {
    // 隐私模式或禁用存储：没有上下文，编辑器保持空。
    return undefined
  }
}

/**
 * 读取入口上下文但不删除，调用方可先决定是否使用。
 * @param storage - 默认 `window.localStorage`，测试可注入。
 * @param now - 当前时间，用于过期判断。
 */
export function readImageEditorEntry(
  storage: Storage | undefined = defaultStorage(),
  now = Date.now(),
): ImageEditorEntry | null {
  if (!storage) return null
  let raw = ''
  try {
    raw = storage.getItem(IMAGE_EDITOR_ENTRY_KEY) ?? ''
  } catch {
    return null
  }
  if (!raw.trim()) return null
  try {
    return parseImageEditorEntry(JSON.parse(raw), now)
  } catch {
    return null
  }
}

/**
 * 读取并删除入口上下文：一次打开只消费一次。
 * @param storage - 默认 `window.localStorage`，测试可注入。
 * @param now - 当前时间，用于过期判断。
 */
export function consumeImageEditorEntry(
  storage: Storage | undefined = defaultStorage(),
  now = Date.now(),
): ImageEditorEntry | null {
  if (!storage) return null
  const entry = readImageEditorEntry(storage, now)
  try {
    storage.removeItem(IMAGE_EDITOR_ENTRY_KEY)
  } catch {
    // 删除失败不影响本次导入，过期时间会兜底。
  }
  return entry
}

/**
 * 决定入口上下文要自动导入哪张图片。
 *
 * 只在入口给了图片且该图片确实出现在项目资产列表里时才返回它；图片缺失时不
 * 退化成「导入目录首张」，避免用户点缩略图却导入另一张图。
 * @param entry - 入口上下文，可为 null。
 * @param images - 已读取的项目图片资产。
 * @returns 要导入的相对路径，空串表示不自动导入。
 */
export function entryImportRelative(
  entry: ImageEditorEntry | null,
  images: readonly { readonly relative: string }[],
): string {
  if (!entry || !entry.relative) return ''
  return images.some(row => row.relative === entry.relative) ? entry.relative : ''
}

/**
 * 订阅「再次从画布打开」：图片编辑器首次打开后常驻，面板在 iframe 里写入
 * localStorage 会向同源的宿主文档派发 storage 事件，借此重新应用入口上下文。
 * @param listener - 收到未过期且未消费的入口时调用。
 * @returns 取消订阅。
 */
export function watchImageEditorEntry(listener: (entry: ImageEditorEntry) => void): () => void {
  if (typeof window === 'undefined') return () => undefined
  const onStorage = (event: StorageEvent): void => {
    if (event.key !== IMAGE_EDITOR_ENTRY_KEY) return
    const entry = consumeImageEditorEntry()
    if (entry) listener(entry)
  }
  window.addEventListener('storage', onStorage)
  return () =>{  window.removeEventListener('storage', onStorage) }
}
