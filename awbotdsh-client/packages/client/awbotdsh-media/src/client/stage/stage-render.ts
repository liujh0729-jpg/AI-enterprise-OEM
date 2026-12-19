/**
 * 导演台逐帧导出：采样 → 渲染 → 编码（或 PNG 序列）。
 *
 * 与编辑预览共用 `sampleCamera` / `sampleActor` 与同一个 three 场景构建，
 * 保证所见即所得；编码器不可用时降级为 PNG 序列打包。
 */

import * as THREE from 'three'
import type { StageDocument, StageShot } from '../../contract/stage.ts'
import { sampleActor, sampleCamera } from './domain/sampling.ts'
import { applyActorSnapshot, applyCamera, buildShotScene } from './three-scene.ts'
import { canEncodeVideo, openFrameEncoder } from './video-encoder.ts'

/** 画幅字符串 → 宽高比；`custom:W:H` 取两段数值。 */
export function aspectOf(aspect: string): number {
  const custom = aspect.match(/^custom:([0-9.]+):([0-9.]+)$/u)
  if (custom) return Number(custom[1]) / Math.max(0.1, Number(custom[2]))
  const parts = aspect.split(':').map(Number)
  return parts.length === 2 && parts[0] && parts[1] ? parts[0] / parts[1] : 16 / 9
}

/** 导出尺寸：短边 720，宽高取偶数。 */
export function exportSize(aspect: string): { width: number; height: number } {
  const ratio = aspectOf(aspect)
  const even = (value: number): number => Math.max(2, Math.round(value / 2) * 2)
  return ratio >= 1 ? { width: 1280, height: even(1280 / ratio) } : { width: even(720 * ratio), height: 720 }
}

/** 把镜头在某一帧投影到场景。 */
function poseShot(
  shot: StageShot,
  frame: number,
  fps: number,
  size: { width: number; height: number },
  scene: ReturnType<typeof buildShotScene>,
): void {
  const camera = sampleCamera(shot.cameraTrack, frame, shot.camera)
  applyCamera(scene.camera, camera, size.width, size.height)
  for (const actor of shot.actors) {
    const node = scene.actors.get(actor.id)
    if (!node) continue
    const clip = actor.pose?.clip ?? undefined
    const snapshot = sampleActor(actor, shot.actorTracks[actor.id] ?? [], frame, fps, name => (name === clip ? 1 : undefined))
    applyActorSnapshot(node, snapshot)
  }
}

export interface RenderResult {
  readonly blob: Blob
  readonly mime: string
  readonly frames: number
  readonly width: number
  readonly height: number
  readonly codec: string
  /** 无编码器时的降级说明（PNG 序列已打包为 zip）。 */
  readonly degraded?: string
}

export interface RenderOptions {
  /** 只导出这个镜头；缺省为活动镜头。 */
  readonly shotId?: string
  /** 首选编码不可用、实际换了编码器族时调用（结果里的 codec 是实际编码）。 */
  readonly onCodecFallback?: (requested: readonly string[], actual: string) => void
  readonly onProgress?: (done: number, total: number) => void
  readonly signal?: AbortSignal
  /** 输出尺寸；缺省按镜头画幅（短边 720）。 */
  readonly width?: number
  readonly height?: number
  /** 帧率；缺省用镜头时间轴帧率。 */
  readonly fps?: number
  /** 帧范围（镜头时间轴帧号）；缺省导出整个镜头。 */
  readonly frameStart?: number
  readonly frameEnd?: number
  /** 封装、编码器族与码率。 */
  readonly container?: 'mp4' | 'webm' | 'mov'
  readonly codecs?: readonly ('avc' | 'hevc' | 'av1' | 'vp9' | 'vp8')[]
  readonly bitrateKbps?: number
}

/** 契约里的编码器名 → WebCodecs 编码器族 ID。 */
export function encoderFamilies(codec: string): ('avc' | 'hevc' | 'av1' | 'vp9' | 'vp8')[] {
  switch (codec) {
    case 'h265': return ['hevc', 'avc']
    case 'vp9': return ['vp9', 'vp8']
    case 'av1': return ['av1', 'avc']
    case 'prores': return ['avc']
    default: return ['avc']
  }
}

function rendererFor(width: number, height: number): THREE.WebGLRenderer {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
  renderer.setSize(width, height, false)
  renderer.shadowMap.enabled = true
  return renderer
}

/**
 * 导出活动镜头为视频。
 *
 * 有 WebCodecs 时编码为视频；否则逐帧 PNG 打包成 zip（`application/zip`），
 * 结果里带 `degraded` 说明，由调用方提示用户。尺寸、帧率、帧范围、
 * 封装与码率都可以由导出设置覆盖。
 */
export async function renderStage(document: StageDocument, options: RenderOptions = {}): Promise<RenderResult> {
  const shot = document.shots.find(item => item.id === (options.shotId ?? document.activeShotId)) ?? document.shots[0]
  if (!shot) throw new Error('导演台没有镜头')
  const timelineFps = shot.timeline.fps
  const fps = options.fps ?? timelineFps
  const defaultSize = exportSize(shot.camera.aspectRatio)
  const width = even(options.width ?? defaultSize.width)
  const height = even(options.height ?? defaultSize.height)
  // 帧号统一属于镜头时间轴（timelineFps）；导出按 fps 重采样，
  // 改输出帧率只改变帧密度，不改变动画速度与时长。
  const lastFrame = Math.max(1, Math.round(timelineFps * shot.timeline.durationSeconds))
  const start = Math.max(0, Math.round(options.frameStart ?? 0))
  const end = Math.min(lastFrame, Math.round(options.frameEnd ?? lastFrame))
  const spanFrames = Math.max(1, end - start)
  const totalFrames = Math.max(1, Math.round(spanFrames / timelineFps * fps))
  const timelineFrameAt = (index: number): number => start + index * (timelineFps / fps)
  const renderer = rendererFor(width, height)
  const scene = buildShotScene(shot)
  const size = { width, height }
  const encoder = canEncodeVideo()
    ? await openFrameEncoder(width, height, fps, {
      ...(options.container ? { container: options.container } : {}),
      ...(options.codecs ? { codecs: options.codecs } : {}),
      ...(options.bitrateKbps ? { bitrateKbps: options.bitrateKbps } : {}),
      ...(options.onCodecFallback ? { onCodecFallback: options.onCodecFallback } : {}),
    })
    : null
  const pngs: Blob[] = []

  try {
    for (let done = 0; done < totalFrames; done += 1) {
      if (options.signal?.aborted) {
        encoder?.cancel()
        throw new DOMException('导出已取消', 'AbortError')
      }
      poseShot(shot, timelineFrameAt(done), timelineFps, size, scene)
      renderer.render(scene.scene, scene.camera)
      if (encoder) await encoder.add(renderer.domElement)
      else pngs.push(await canvasBlob(renderer.domElement))
      options.onProgress?.(done + 1, totalFrames)
    }
    if (encoder) {
      const blob = await encoder.finish()
      const mime = options.container === 'webm' ? 'video/webm' : options.container === 'mov' ? 'video/quicktime' : 'video/mp4'
      return { blob, mime, frames: totalFrames, width, height, codec: encoder.codec }
    }
    return {
      blob: new Blob(pngs, { type: 'application/zip' }),
      mime: 'application/zip',
      frames: totalFrames,
      width,
      height,
      codec: 'none',
      degraded: '当前浏览器不支持视频编码，已导出 PNG 序列（zip）',
    }
  } finally {
    renderer.dispose()
  }
}

/** 取偶数，视频编码要求宽高为偶数。 */
function even(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2)
}

function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('画面导出失败'))
    }, 'image/png')
  })
}
