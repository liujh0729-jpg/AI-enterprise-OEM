/**
 * HLS（m3u8）解析、下载与合并，以及域名拦截规则、加密文件解密。
 *
 * 移植自 res-downloader 的资源识别与下载逻辑，并补齐它对 m3u8 只识别不下载的缺口：
 * - 解析 master playlist 选码率、media playlist 的分片与 EXT-X-KEY（AES-128）；
 * - 并发拉取分片，按序号拼接，AES-128 用分片 IV 解密；
 * - 输出 TS/MP4 字节，由调用方写入数字资产本地仓库。
 * 域名规则移植自 core/rule.go：`*` 全部、`*.qq.com` 子域、精确匹配、`!` 否定，后者覆盖前者。
 */
import { createDecipheriv } from 'node:crypto'

export interface HlsKey { method: 'AES-128' | 'NONE'; uri: string; iv: string }
export interface HlsPlaylist {
  master: boolean
  variants: Array<{ bandwidth: number; uri: string }>
  segments: string[]
  key: HlsKey | null
  targetDuration: number
  endList: boolean
}

/** 按基准地址解析相对 URI。 */
function resolveUri (base: string, value: string): string {
  try { return new URL(value, base).toString() } catch { return value }
}

/** 解析一条 m3u8 文本（master 或 media playlist）。 */
export function parseM3u8 (text: string, baseUrl: string): HlsPlaylist {
  const lines = String(text || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  const playlist: HlsPlaylist = { master: false, variants: [], segments: [], key: null, targetDuration: 0, endList: false }
  let pendingKey: HlsKey | null = null
  for (const line of lines) {
    if (line.startsWith('#EXT-X-STREAM-INF')) {
      playlist.master = true
      const bandwidth = Number(/BANDWIDTH=(\d+)/.exec(line)?.[1] || 0)
      const next = lines[lines.indexOf(line) + 1]
      if (next && !next.startsWith('#')) playlist.variants.push({ bandwidth, uri: resolveUri(baseUrl, next) })
    } else if (line.startsWith('#EXT-X-KEY')) {
      const method = /METHOD=([A-Z0-9-]+)/.exec(line)?.[1] || 'NONE'
      if (method === 'NONE') pendingKey = null
      else {
        const uri = /URI="([^"]+)"/.exec(line)?.[1] || ''
        pendingKey = { method: 'AES-128', uri: resolveUri(baseUrl, uri), iv: /IV=0x([0-9a-f]+)/i.exec(line)?.[1] || '' }
      }
    } else if (line.startsWith('#EXT-X-TARGETDURATION')) {
      playlist.targetDuration = Number(line.split(':')[1]) || 0
    } else if (line === '#EXT-X-ENDLIST') {
      playlist.endList = true
    } else if (!line.startsWith('#')) {
      if (!playlist.master) {
        playlist.segments.push(resolveUri(baseUrl, line))
        if (pendingKey) playlist.key = pendingKey
      }
    }
  }
  return playlist
}

/** 选择 master playlist 里码率最高的变体；没有变体时返回空串。 */
export function bestVariant (playlist: HlsPlaylist): string {
  if (!playlist.variants.length) return ''
  return playlist.variants.slice().sort((a, b) => b.bandwidth - a.bandwidth)[0]?.uri ?? ''
}

/** 分片序号对应的 AES-128 IV：显式 IV 优先，否则用 16 字节大端序号。 */
export function segmentIv (explicit: string, index: number): Buffer {
  if (explicit) return Buffer.from(explicit.padStart(32, '0').slice(-32), 'hex')
  const iv = Buffer.alloc(16)
  iv.writeUInt32BE(Math.floor(index / 0x1_0000_0000) >>> 0, 0)
  iv.writeUInt32BE(index >>> 0, 12)
  return iv
}

/** AES-128-CBC 解密一个分片（PKCS#7 padding）。 */
export function decryptSegment (bytes: Uint8Array, key: Uint8Array, iv: Buffer): Uint8Array<ArrayBuffer> {
  const decipher = createDecipheriv('aes-128-cbc', key, iv)
  const out = Buffer.concat([decipher.update(bytes), decipher.final()])
  return new Uint8Array(out)
}

export interface FetchLike { (url: string, init?: { signal?: AbortSignal }): Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }> }

/**
 * 下载并合并一个 m3u8：选最佳码率 → 并发拉分片 → 解密 → 按序拼接。
 * @param url - m3u8 地址。
 * @param options - 并发数、进度回调、取消信号、注入的 fetch。
 * @returns 合并后的字节与分片数。
 */
export async function downloadHls (
  url: string,
  options: { concurrency?: number; signal?: AbortSignal; fetchImpl?: FetchLike; onProgress?: (done: number, total: number) => void } = {},
): Promise<{ bytes: Uint8Array; segments: number }> {
  const fetcher = options.fetchImpl ?? (fetch as unknown as FetchLike)
  const readText = async (target: string): Promise<{ text: string; finalUrl: string }> => {
    const response = await fetcher(target, options.signal ? { signal: options.signal } : {})
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return { text: await new Response(await response.arrayBuffer()).text(), finalUrl: target }
  }
  let loaded = await readText(url)
  let playlist = parseM3u8(loaded.text, loaded.finalUrl)
  if (playlist.master) {
    const variant = bestVariant(playlist)
    if (!variant) throw new Error('m3u8 里没有可用的码率变体')
    loaded = await readText(variant)
    playlist = parseM3u8(loaded.text, loaded.finalUrl)
  }
  if (!playlist.segments.length) throw new Error('m3u8 里没有分片：可能是直播流，请复制链接到其它工具录制')
  let keyBytes: Uint8Array | null = null
  if (playlist.key && playlist.key.method === 'AES-128') {
    const keyResponse = await fetcher(playlist.key.uri, options.signal ? { signal: options.signal } : {})
    if (!keyResponse.ok) throw new Error(`读取解密密钥失败：HTTP ${keyResponse.status}`)
    keyBytes = new Uint8Array(await keyResponse.arrayBuffer())
    if (keyBytes.length !== 16) throw new Error('解密密钥长度不是 16 字节')
  }
  const total = playlist.segments.length
  const parts: Array<Uint8Array | null> = new Array(total).fill(null)
  let next = 0
  let done = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next
      next += 1
      if (index >= total) return
      if (options.signal?.aborted) throw new Error('已取消')
      const segment = playlist.segments[index]
      if (segment === undefined) return
      const response = await fetcher(segment, options.signal ? { signal: options.signal } : {})
      if (!response.ok) throw new Error(`分片 ${index + 1} 失败：HTTP ${response.status}`)
      let bytes = new Uint8Array(await response.arrayBuffer())
      if (keyBytes) bytes = decryptSegment(bytes, keyBytes, segmentIv(playlist.key?.iv || '', index))
      parts[index] = bytes
      done += 1
      options.onProgress?.(done, total)
    }
  }
  const concurrency = Math.max(1, Math.min(16, options.concurrency || 4))
  await Promise.all(Array.from({ length: concurrency }, () => worker()))
  const present = parts.filter((part): part is Uint8Array => Boolean(part))
  const size = present.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(size)
  let offset = 0
  for (const part of present) { out.set(part, offset); offset += part.length }
  return { bytes: out, segments: total }
}

// ---------------- 域名拦截规则（core/rule.go） ----------------

/**
 * 规则匹配：`*` 匹配全部；`*.example.com` 匹配子域；`example.com` 精确匹配该域及其子域；
 * `!pattern` 否定（排除）。按顺序评估，后面的规则覆盖前面的结论。
 * @param host - 主机名。
 * @param rules - 多行规则文本。
 * @returns 是否应拦截（默认拦截，只要出现过规则）。
 */
export function matchDomainRule (host: string, rules: string): boolean {
  const lines = String(rules || '').split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'))
  if (!lines.length) return true
  const name = String(host || '').toLowerCase()
  let matched = false
  for (const line of lines) {
    const negate = line.startsWith('!')
    const pattern = (negate ? line.slice(1) : line).toLowerCase()
    if (!pattern) continue
    const hit = pattern === '*'
      ? true
      : pattern.startsWith('*.')
        ? name.endsWith(pattern.slice(1)) && name !== pattern.slice(2)
        : name === pattern || name.endsWith('.' + pattern)
    if (hit) matched = !negate
  }
  return matched
}

/** 视频号等平台的加密文件解密（XOR 前 N 字节，密钥来自前端/官方流程）。 */
export function xorDecrypt (bytes: Uint8Array, key: Uint8Array, length = key.length): Uint8Array {
  const out = new Uint8Array(bytes)
  const limit = Math.min(length, out.length)
  for (let index = 0; index < limit; index += 1) out[index] = (out[index] ?? 0) ^ (key[index % key.length] ?? 0)
  return out
}
