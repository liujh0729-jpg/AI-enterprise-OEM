/**
 * 浏览器端 MP4 编码：WebCodecs `VideoEncoder` + mediabunny 封装。
 *
 * mediabunny 按需动态加载（只在导出时拉取，不进入首屏 bundle）。
 * 浏览器不支持 WebCodecs 时返回 null，由调用方降级为 PNG 序列。
 */

interface FrameEncoder {
  readonly codec: string
  /** 追加一帧画布；时间戳按帧序计算。 */
  add: (canvas: HTMLCanvasElement) => Promise<void>
  /** 收尾并返回 MP4 Blob。 */
  finish: () => Promise<Blob>
  /** 中止：释放编码器并丢弃已编码数据。 */
  cancel: () => void
}

interface VideoEncoderLike {
  configure: (config: Record<string, unknown>) => void
  encode: (frame: unknown, options?: { keyFrame?: boolean }) => void
  flush: () => Promise<void>
  close: () => void
  readonly state: string
}

interface VideoFrameLike {
  close: () => void
}

interface WebCodecs {
  readonly VideoEncoder?: new (init: { chunk: (chunk: unknown) => void; error: (error: Error) => void }) => VideoEncoderLike
  readonly VideoFrame?: new (source: CanvasImageSource, init: { timestamp: number; duration: number }) => VideoFrameLike
}

function webCodecs(): WebCodecs {
  return globalThis as unknown as WebCodecs
}

/** 当前浏览器能否用 WebCodecs 编码视频。 */
export function canEncodeVideo(): boolean {
  const support = webCodecs()
  return typeof support.VideoEncoder === 'function' && typeof support.VideoFrame === 'function'
}

interface MuxerOutput {
  start: () => Promise<void>
  addVideoTrack: (source: unknown, options: { frameRate: number }) => void
  finalize: () => Promise<void>
  cancel: () => Promise<void>
  readonly target: { buffer?: ArrayBuffer | null }
  readonly state: string
}

/** 编码选项：封装、编码器族与码率；缺省沿用 MP4 + 自动编码 + 高质量。 */
export interface EncodeOptions {
  readonly container?: 'mp4' | 'webm' | 'mov'
  /** 期望的编码器族顺序；不可用时退回其余可用编码。 */
  readonly codecs?: readonly ('avc' | 'hevc' | 'av1' | 'vp9' | 'vp8')[]
  /** 目标码率（kbps）；缺省用封装的默认质量。 */
  readonly bitrateKbps?: number
  /**
   * 实际使用的编码器族与首选不同时调用（如首选 HEVC 但浏览器只支持 AVC）：
   * 调用方据此提示用户按实际编码而不是所选编码封装输出。
   */
  readonly onCodecFallback?: (requested: readonly string[], actual: string) => void
}

/** 封装名 → mediabunny 输出格式。 */
function outputFormatOf(container: EncodeOptions['container'], mediabunny: Record<string, unknown>): unknown {
  if (container === 'webm') return new (mediabunny.WebMOutputFormat as new () => unknown)()
  if (container === 'mov') return new (mediabunny.MovOutputFormat as new () => unknown)()
  return new (mediabunny.Mp4OutputFormat as new () => unknown)()
}

/**
 * 打开一个 MP4 帧编码器。
 *
 * @param width - 偶数宽。
 * @param height - 偶数高。
 * @param fps - 帧率。
 * @param options - 封装、编码器族与码率
 * @returns 编码器；浏览器不支持 WebCodecs 或封装器加载失败时返回 null。
 */
export async function openFrameEncoder(width: number, height: number, fps: number, options: EncodeOptions = {}): Promise<FrameEncoder | null> {
  const support = webCodecs()
  const Encoder = support.VideoEncoder
  const Frame = support.VideoFrame
  if (!Encoder || !Frame) return null
  const mediabunny = await import('mediabunny').catch(() => null)
  if (!mediabunny) return null
  const { BufferTarget, CanvasSource, Output, getFirstEncodableVideoCodec } = mediabunny
  // 用户选择的编码器族排在前面，其余作为后备。
  type CodecFamily = 'avc' | 'hevc' | 'av1' | 'vp9' | 'vp8'
  const preferred = (options.codecs ?? []) as readonly CodecFamily[]
  const candidates = [...preferred, 'avc', 'av1', 'vp9'].filter((name, i, all): name is CodecFamily => all.indexOf(name) === i && name !== 'hevc')
  const codec = await getFirstEncodableVideoCodec(candidates, { width, height })
  if (!codec) return null
  if (preferred.length > 0 && !(preferred as readonly string[]).includes(codec)) options.onCodecFallback?.(preferred, codec)

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) return null

  const muxer = new Output({
    format: outputFormatOf(options.container, mediabunny as unknown as Record<string, unknown>) as never,
    target: new BufferTarget(),
  }) as unknown as MuxerOutput
  const source = new CanvasSource(canvas, {
    codec,
    ...(options.bitrateKbps ? { bitrate: options.bitrateKbps * 1000 } : { quality: 'high' }),
    keyFrameInterval: 2,
    latencyMode: 'quality',
  })
  muxer.addVideoTrack(source, { frameRate: fps })
  await muxer.start()

  let frameIndex = 0
  let cancelled = false
  const encoder: FrameEncoder = {
    codec,
    async add(frameCanvas: HTMLCanvasElement): Promise<void> {
      if (cancelled) return
      context.clearRect(0, 0, width, height)
      context.drawImage(frameCanvas, 0, 0, width, height)
      await source.add(frameIndex / fps, 1 / fps, { keyFrame: frameIndex % (fps * 2) === 0 })
      frameIndex += 1
    },
    async finish(): Promise<Blob> {
      await muxer.finalize()
      const buffer = muxer.target.buffer
      if (!buffer) throw new Error('视频文件生成失败')
      const type = options.container === 'webm' ? 'video/webm' : options.container === 'mov' ? 'video/quicktime' : 'video/mp4'
      return new Blob([buffer], { type })
    },
    cancel: (): void => {
      cancelled = true
      if (muxer.state !== 'finalized') void muxer.cancel().catch(() => undefined)
    },
  }
  return encoder
}
