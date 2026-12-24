/**
 * 模型来源地址与安全工具：移植自 AIPDD `aipdd-model/src/model_asset/download.rs`。
 *
 * - 支持 HuggingFace（`hf://`、`https://huggingface.co/...`）与 ModelScope
 *   （`ms://`、`https://modelscope.cn/models/...`）仓库根，解析成具体文件地址；
 * - glob（`*`、`?`）匹配 include 模式；
 * - 相对路径校验、URL 脱敏、日志截断。
 */

/** 模型下载来源（只声明本模块用到的字段）。 */
export interface ModelSource {
  readonly url: string
  readonly revision?: string | null
  readonly provider?: string | null
  readonly includePatterns?: readonly string[]
}

/** 目录内文件地址必须满足的相对路径规则：不能为空、不能绝对、不能含 `..`。 */
export function safeRelativePath(value: string): string | null {
  const trimmed = value.trim().replace(/\\/g, '/')
  if (!trimmed || trimmed.startsWith('/') || /^[A-Za-z]:/.test(trimmed)) return null
  if (trimmed.split('/').some((part) => part === '..' || part === '')) return null
  return trimmed
}

/** 文件名只保留常规字符，避免路径穿越。 */
export function safeFilename(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]/g, '_')
  return cleaned.trim().replace(/^\.+/, '') || 'model'
}

/**
 * glob 匹配：`*` 匹配任意（含空）字符序列，`?` 匹配单个字符。
 * @param pattern - 模式。
 * @param value - 待匹配文本。
 * @returns 是否匹配。
 */
export function globMatch(pattern: string, value: string): boolean {
  const cache = new Map<string, boolean>()
  const inner = (pi: number, vi: number): boolean => {
    const key = `${pi}:${vi}`
    const hit = cache.get(key)
    if (hit !== undefined) return hit
    let result: boolean
    if (pi === pattern.length) {
      result = vi === value.length
    } else if (pattern[pi] === '*') {
      result = inner(pi + 1, vi) || (vi < value.length && inner(pi, vi + 1))
    } else if (pattern[pi] === '?') {
      result = vi < value.length && inner(pi + 1, vi + 1)
    } else {
      result = vi < value.length && pattern[pi] === value[vi] && inner(pi + 1, vi + 1)
    }
    cache.set(key, result)
    return result
  }
  return inner(0, 0)
}

/**
 * 从 ModelScope 仓库根解析仓库名（`org/name`）。
 * @param base - 来源地址。
 * @returns 仓库名；不是 ModelScope 根时返回 undefined。
 */
export function modelscopeRepoFromBase(base: string): string | undefined {
  const trimmed = base.trim().replace(/\/+$/, '')
  if (trimmed.startsWith('ms://')) {
    const repo = trimmed.slice(5).replace(/^\/+|\/+$/g, '')
    return repo || undefined
  }
  const normalized = trimmed
    .replace('https://www.modelscope.cn/', 'https://modelscope.cn/')
    .replace('http://www.modelscope.cn/', 'http://modelscope.cn/')
  const path = normalized.startsWith('https://modelscope.cn/')
    ? normalized.slice('https://modelscope.cn/'.length)
    : normalized.startsWith('http://modelscope.cn/') ? normalized.slice('http://modelscope.cn/'.length) : undefined
  if (path === undefined) return undefined
  let tail = ''
  const marker = '/models/'
  const start = normalized.indexOf(marker)
  tail = start >= 0 ? normalized.slice(start + marker.length) : path
  tail = tail.replace(/^\/+|\/+$/g, '')
  if (!tail) return undefined
  for (const suffix of ['/files', '/repo/files']) {
    if (tail.endsWith(suffix)) { tail = tail.slice(0, -suffix.length).replace(/^\/+|\/+$/g, ''); break }
  }
  const tree = tail.split('/tree/')[0]
  if (tree !== undefined) tail = tree
  tail = tail.replace(/\.git$/, '').split('?')[0] ?? tail
  return tail.includes('/') ? tail : undefined
}

/** 是否是仓库根（HF 或 ModelScope），而不是具体文件地址。 */
export function isRepoRoot(base: string): boolean {
  const trimmed = base.trim().replace(/\/+$/, '')
  const hf = trimmed.startsWith('hf://')
    || (trimmed.startsWith('https://huggingface.co/') && !trimmed.includes('/resolve/') && !trimmed.includes('/blob/'))
  return hf || modelscopeRepoFromBase(trimmed) !== undefined
}

/**
 * 来源的 revision：显式配置优先；ModelScope 默认 `master`，其余 `main`。
 * @param source - 模型来源。
 * @returns 规范化后的 revision。
 */
export function sourceRevision(source: ModelSource): string {
  const configured = (source.revision ?? '').trim()
  const isModelscope = modelscopeRepoFromBase(source.url.trim().replace(/\/+$/, '')) !== undefined
  const revision = configured
    ? configured.split('@').pop() ?? configured
    : isModelscope ? 'master' : 'main'
  const trimmed = revision.replace(/^\/+|\/+$/g, '')
  if (isModelscope && /^(api\/v1|api)$/i.test(trimmed)) return 'master'
  return trimmed
}

/**
 * 目录模型里一个相对文件的下载地址。
 * @param source - 模型来源。
 * @param relative - 相对路径。
 * @returns 可直接下载的 URL。
 */
export function remoteDirectoryFileUrl(source: ModelSource, relative: string): string {
  const rel = relative.trim().replace(/^\/+/, '').replace(/\\/g, '/')
  if (!rel || safeRelativePath(rel) === null) throw new Error(`目录模型文件路径非法：${rel}`)
  const base = source.url.trim().replace(/\/+$/, '')
  if (!base) throw new Error('目录模型下载来源为空')
  const revision = sourceRevision(source)
  if (base.startsWith('hf://')) {
    return `https://huggingface.co/${base.slice(5).replace(/^\/+|\/+$/g, '')}/resolve/${revision}/${rel}`
  }
  if (base.startsWith('https://huggingface.co/') && !base.includes('/resolve/')) {
    const [repoUrl, rev] = base.includes('/tree/') ? base.split('/tree/', 2) : [base, revision]
    return `${(repoUrl ?? base).replace(/\/+$/, '')}/resolve/${(rev ?? revision).replace(/^\/+|\/+$/g, '')}/${rel}`
  }
  const msRepo = modelscopeRepoFromBase(base)
  if (msRepo) return `https://modelscope.cn/api/v1/models/${msRepo}/repo?Revision=${revision}&FilePath=${rel}`
  return `${base}/${rel}`
}

/**
 * 单文件模型的下载地址：仓库根时按 include 模式或文件名展开，否则原样返回。
 * @param source - 模型来源。
 * @param fallbackFilename - 没有 include 模式时使用的文件名。
 * @returns 下载 URL。
 */
export function remoteFileUrl(source: ModelSource, fallbackFilename: string): string {
  const base = source.url.trim().replace(/\/+$/, '')
  if (!base) throw new Error('模型下载来源为空')
  if (!isRepoRoot(base)) return source.url
  const relative = (source.includePatterns ?? [])
    .map((value) => value.trim().replace(/^\/+/, '').replace(/\\/g, '/'))
    .find((value) => value && !value.includes('*') && !value.includes('?')) ?? fallbackFilename
  if (safeRelativePath(relative) === null) throw new Error(`模型文件路径非法：${relative}`)
  return remoteDirectoryFileUrl(source, relative)
}

/**
 * URL 脱敏：去掉 `user:password@` 部分，日志里只留主机。
 * @param value - 原始 URL。
 * @returns 脱敏文本。
 */
export function redactUrl(value: string): string {
  const scheme = value.indexOf('://')
  if (scheme < 0) return value
  const after = scheme + 3
  const at = value.slice(after).indexOf('@')
  return at < 0 ? value : `${value.slice(0, after)}***${value.slice(after + at)}`
}

/**
 * 截断日志文本。
 * @param value - 原文。
 * @param maxChars - 上限字符数。
 * @returns 截断后的文本。
 */
export function truncateLog(value: string, maxChars: number): string {
  const chars = [...value]
  return chars.length <= maxChars ? value : `${chars.slice(0, maxChars).join('')}...`
}
