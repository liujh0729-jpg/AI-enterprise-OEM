/**
 * 跟踪/重建工作区：导入视频 → 抽帧跟踪 → 相机解算 → 1~4 档白模。
 *
 * 分层：本组件只做交互与展示；解码在 `decode.ts`，管线在
 * `src/client/stage/reconstruction`（纯计算，可移进 Worker），结果转换在 `convert.ts`。
 * 重建完成通过 `onReconstructed` 回调交给上层保存进文档。
 */

import { createElement, useCallback, useEffect, useRef, useState } from 'react'
import type { StageReconstruction, StageVideoMeta } from '../../../contract/stage.ts'
import { runPipeline, type PipelineResult } from '../../stage/reconstruction/index.ts'
import type { AssetId } from '../../../contract/ids.ts'
import { ReconstructionPanel } from './ReconstructionPanel.tsx'
import { decodeVideo } from './decode.ts'
import { toStageReconstruction } from './convert.ts'
import { frameTime, keyframeList, trackDotsAtFrame } from './overlay-data.ts'
import styles from './tracking.module.css'

export interface TrackingWorkspaceProps {
  readonly locale: string
  /** 源视频素材 id 与可播放地址；缺省时需要用户先选择视频。 */
  readonly source?: { readonly assetId: AssetId; readonly url: string; readonly fileName?: string }
  /** 已有重建结果（打开文档时）。 */
  readonly reconstruction?: StageReconstruction
  /** 重建完成（含档位调整后的最新结果）。 */
  readonly onReconstructed: (reconstruction: StageReconstruction) => void
  /** 可选：把选中档位网格交给视口显示。 */
  readonly onTierPreview?: (tier: 1 | 2 | 3 | 4) => void
  /** 可选：用户选择本地视频时回调（file 与可播放 URL）；缺省时只显示预览。 */
  readonly onPickVideo?: (file: File, url: string) => void
}

type Phase = 'idle' | 'decoding' | 'tracking' | 'done' | 'error'

/** 预览用的固定帧率：解码与播放按它换算帧号。 */
const PREVIEW_FPS = 30

/** 渲染跟踪工作区。 */
export function TrackingWorkspace(props: TrackingWorkspaceProps): ReturnType<typeof createElement> {
  const [document, setDocument] = useState<StageReconstruction | undefined>(props.reconstruction)
  const [phase, setPhase] = useState<Phase>(props.reconstruction ? 'done' : 'idle')
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [frame, setFrame] = useState(0)
  const [frameCount, setFrameCount] = useState(0)
  const [openPanels, setOpenPanels] = useState<string[]>(['recon-stats', 'recon-tiers'])
  const [tierTriangles, setTierTriangles] = useState<Record<number, number>>({})
  const pipelineRef = useRef<PipelineResult | null>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const pickInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setDocument(props.reconstruction)
  }, [props.reconstruction])

  const togglePanel = useCallback((id: string) => {
    setOpenPanels(current => (current.includes(id) ? current.filter(item => item !== id) : [...current, id]))
  }, [])

  const run = useCallback(async () => {
    const source = props.source
    if (!source) {
      setError('请先在素材库选择一段视频')
      return
    }
    setError(null)
    setPhase('decoding')
    setProgress(0)
    try {
      const decoded = await decodeVideo(source.url, {
        maxSize: 720,
        onProgress: (done, total) => setProgress(done / Math.max(1, total)),
      })
      setFrameCount(decoded.info.frameCount)
      setPhase('tracking')
      setProgress(0)
      // 让出一帧，保证进度条先渲染再开始重计算。
      await new Promise<void>(resolve => setTimeout(resolve, 16))
      const result = runPipeline(decoded.frames, decoded.info, {})
      pipelineRef.current = result
      const meta: StageVideoMeta = {
        assetId: source.assetId,
        ...(source.fileName ? { fileName: source.fileName } : {}),
        width: decoded.info.width,
        height: decoded.info.height,
        fps: decoded.info.fps,
        durationSeconds: decoded.info.frameCount / Math.max(1, decoded.info.fps),
        frameCount: decoded.info.frameCount,
      }
      const converted = toStageReconstruction(meta, result)
      setDocument(converted)
      setTierTriangles(Object.fromEntries(result.tiers.map(tier => [tier.tier, tier.triangleCount])))
      props.onReconstructed(converted)
      setPhase('done')
      setProgress(1)
    } catch (cause) {
      setPhase('error')
      setError(cause instanceof Error ? cause.message : '重建失败')
    }
  }, [props])

  const toggleTier = useCallback((tier: 1 | 2 | 3 | 4, enabled: boolean) => {
    setDocument(current => {
      if (!current) return current
      const next: StageReconstruction = {
        ...current,
        tiers: current.tiers.map(item => (item.tier === tier ? { ...item, enabled } : item)),
      }
      props.onReconstructed(next)
      return next
    })
  }, [props])

  const setScaleDistance = useCallback((meters: number) => {
    setDocument(current => {
      if (!current) return current
      const next: StageReconstruction = {
        ...current,
        scaleAnchor: current.scaleAnchor
          ? { ...current.scaleAnchor, knownDistance: meters }
          : { pointA: [0, 0, 0], pointB: [0, 0, 0], knownDistance: meters },
      }
      props.onReconstructed(next)
      return next
    })
  }, [props])

  const busy = phase === 'decoding' || phase === 'tracking'
  const maxFrame = Math.max(0, frameCount - 1)
  // 预览叠加：当前帧的跟踪点、关键帧位置（对齐到视频像素坐标）。
  const sourceWidth = document?.video.width ?? 640
  const sourceHeight = document?.video.height ?? 360
  const dots = trackDotsAtFrame(document, frame)
  const keyframes = keyframeList(document)

  return createElement('div', { className: styles.root },
    createElement('div', { className: styles.viewer },
      createElement('div', { className: styles.canvasWrap, style: { aspectRatio: `${sourceWidth} / ${sourceHeight}` } },
        props.source
          ? createElement('video', {
            ref: videoRef,
            src: props.source.url,
            muted: true,
            playsInline: true,
            onLoadedMetadata: (event: { currentTarget: HTMLVideoElement }) => setFrameCount(Math.round(event.currentTarget.duration * PREVIEW_FPS)),
            onTimeUpdate: (event: { currentTarget: HTMLVideoElement }) => setFrame(Math.round(event.currentTarget.currentTime * PREVIEW_FPS)),
          })
          : createElement('div', { className: styles.empty }, '尚未选择视频。\n在素材库选择一段视频后，这里会显示预览。'),
        createElement('svg', {
          className: styles.trackOverlay,
          viewBox: `0 0 ${sourceWidth} ${sourceHeight}`,
          preserveAspectRatio: 'none',
        },
        ...dots.slice(0, 400).map(dot => createElement('circle', {
          key: dot.trackId,
          cx: dot.x,
          cy: dot.y,
          r: 2.5,
          className: styles.trackDot,
        })),
        ...keyframes.map(keyframe => createElement('line', {
          key: `kf-${keyframe}`,
          x1: 0,
          x2: 0,
          y1: 0,
          y2: sourceHeight,
          className: styles.keyframeLine,
          transform: `translate(${(keyframe / Math.max(1, maxFrame)) * sourceWidth}, 0)`,
        })),
        ),
      ),
      createElement('div', { className: styles.transport },
        createElement('button', {
          type: 'button',
          className: styles.button,
          disabled: busy,
          onClick: () => void run(),
        }, phase === 'idle' ? '开始重建' : '重新重建'),
        props.onPickVideo
          ? createElement('button', { type: 'button', className: styles.button, disabled: busy, onClick: () => pickInput.current?.click() }, '选择视频…')
          : null,
        props.onPickVideo
          ? createElement('input', {
            ref: pickInput,
            type: 'file',
            accept: 'video/*',
            style: { display: 'none' },
            onChange: (event: { target: { files: FileList | null; value: string } }) => {
              const file = event.target.files?.[0]
              if (file) props.onPickVideo?.(file, URL.createObjectURL(file))
              event.target.value = ''
            },
          })
          : null,
        createElement('input', {
          type: 'range',
          min: 0,
          max: Math.max(1, maxFrame),
          value: Math.min(frame, maxFrame),
          onChange: (event: { currentTarget: HTMLInputElement }) => {
            const next = Number(event.currentTarget.value)
            setFrame(next)
            if (videoRef.current) videoRef.current.currentTime = frameTime(next, PREVIEW_FPS)
          },
        }),
        createElement('span', { className: styles.frameLabel }, `${frame} / ${maxFrame}`),
      ),
      busy
        ? createElement('div', { className: styles.progressBar },
          createElement('div', { className: styles.progressFill, style: { width: `${Math.round(progress * 100)}%` } }),
        )
        : null,
      error ? createElement('div', { className: styles.hint }, error) : null,
    ),
    createElement(ReconstructionPanel, {
      reconstruction: document,
      openPanels,
      onTogglePanel: togglePanel,
      onToggleTier: toggleTier,
      onScaleDistance: setScaleDistance,
      tierTriangles,
    }),
  )
}
