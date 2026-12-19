/**
 * 视频解码：把视频文件抽成固定帧率的 RGBA 帧序列。
 *
 * 用 `<video>` + 2D 画布逐帧取像素：不依赖解封装库，任何能播放的文件都能读；
 * 精度以请求的 fps 采样时间点为准，长视频按需取前 N 帧以控制内存。
 */

import type { VideoFrame, VideoInfo } from '../../stage/reconstruction/index.ts'

export interface DecodeOptions {
  /** 采样帧率；缺省用视频原始帧率（按元数据估计）。 */
  readonly fps?: number
  /** 最多解码帧数；缺省 600（约 20 秒 @30fps）。 */
  readonly maxFrames?: number
  /** 解码尺寸上限（长边像素）；缺省 960，越小越快。 */
  readonly maxSize?: number
  /** 进度回调（已解码, 总数）。 */
  readonly onProgress?: (done: number, total: number) => void
  /** 中止信号。 */
  readonly signal?: AbortSignal
}

/** 视频元信息（不解码全部帧）。 */
export function probeVideo(url: string): Promise<VideoInfo> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video')
    video.preload = 'metadata'
    video.muted = true
    video.onloadedmetadata = () => {
      const fps = 30
      resolve({
        width: video.videoWidth,
        height: video.videoHeight,
        fps,
        frameCount: Math.max(1, Math.round(video.duration * fps)),
      })
      video.src = ''
    }
    video.onerror = () => reject(new Error('视频读取失败'))
    video.src = url
  })
}

/** 在指定时间点取一帧画面并返回 RGBA 数据。 */
async function frameAt(video: HTMLVideoElement, context: CanvasRenderingContext2D, time: number, width: number, height: number): Promise<Uint8ClampedArray> {
  await seek(video, time)
  context.drawImage(video, 0, 0, width, height)
  return context.getImageData(0, 0, width, height).data
}

/** 跳转并等待画面就绪。 */
function seek(video: HTMLVideoElement, time: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onSeeked = (): void => {
      video.removeEventListener('seeked', onSeeked)
      video.removeEventListener('error', onError)
      resolve()
    }
    const onError = (): void => {
      video.removeEventListener('seeked', onSeeked)
      video.removeEventListener('error', onError)
      reject(new Error('视频跳帧失败'))
    }
    video.addEventListener('seeked', onSeeked)
    video.addEventListener('error', onError)
    video.currentTime = Math.min(time, Math.max(0, (video.duration || time) - 0.001))
  })
}

/**
 * 解码视频为帧序列。
 *
 * @param url 视频地址（blob URL 或 /drama-media 路径）
 * @param options 采样与尺寸
 * @returns 帧序列与元信息
 */
export async function decodeVideo(url: string, options: DecodeOptions = {}): Promise<{ frames: VideoFrame[]; info: VideoInfo }> {
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  await new Promise<void>((resolve, reject) => {
    video.onloadeddata = () => resolve()
    video.onerror = () => reject(new Error('视频读取失败'))
    video.src = url
  })
  const sourceWidth = video.videoWidth
  const sourceHeight = video.videoHeight
  const fps = options.fps ?? 30
  const duration = Number.isFinite(video.duration) ? video.duration : 0
  const total = Math.max(1, Math.min(options.maxFrames ?? 600, Math.round(duration * fps)))
  const maxSize = options.maxSize ?? 960
  const scale = Math.min(1, maxSize / Math.max(sourceWidth, sourceHeight))
  const width = Math.max(2, Math.round(sourceWidth * scale))
  const height = Math.max(2, Math.round(sourceHeight * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('画布不可用')

  const frames: VideoFrame[] = []
  for (let index = 0; index < total; index += 1) {
    if (options.signal?.aborted) throw new DOMException('解码已取消', 'AbortError')
    const rgba = await frameAt(video, context, index / fps, width, height)
    frames.push({ index, rgba, width, height })
    options.onProgress?.(index + 1, total)
  }
  video.src = ''
  return { frames, info: { width, height, fps, frameCount: frames.length } }
}
