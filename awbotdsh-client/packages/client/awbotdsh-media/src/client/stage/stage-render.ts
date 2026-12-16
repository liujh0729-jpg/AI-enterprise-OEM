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
  readonly onProgress?: (done: number, total: number) => void
  readonly signal?: AbortSignal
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
 * 有 WebCodecs 时编码 MP4；否则逐帧 PNG 打包成 zip（`application/zip`），
 * 结果里带 `degraded` 说明，由调用方提示用户。
 */
export async function renderStage(document: StageDocument, options: RenderOptions = {}): Promise<RenderResult> {
  const shot = document.shots.find(item => item.id === (options.shotId ?? document.activeShotId)) ?? document.shots[0]
  if (!shot) throw new Error('导演台没有镜头')
  const { fps, durationSeconds } = shot.timeline
  const totalFrames = Math.max(1, Math.round(fps * durationSeconds))
  const { width, height } = exportSize(shot.camera.aspectRatio)
  const renderer = rendererFor(width, height)
  const scene = buildShotScene(shot)
  const size = { width, height }
  const encoder = canEncodeVideo() ? await openFrameEncoder(width, height, fps) : null
  const pngs: Blob[] = []

  try {
    for (let frame = 0; frame < totalFrames; frame += 1) {
      if (options.signal?.aborted) {
        encoder?.cancel()
        throw new DOMException('导出已取消', 'AbortError')
      }
      poseShot(shot, frame, fps, size, scene)
      renderer.render(scene.scene, scene.camera)
      if (encoder) await encoder.add(renderer.domElement)
      else pngs.push(await canvasBlob(renderer.domElement))
      options.onProgress?.(frame + 1, totalFrames)
    }
    if (encoder) {
      const blob = await encoder.finish()
      return { blob, mime: 'video/mp4', frames: totalFrames, width, height, codec: encoder.codec }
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

function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('画面导出失败'))
    }, 'image/png')
  })
}
