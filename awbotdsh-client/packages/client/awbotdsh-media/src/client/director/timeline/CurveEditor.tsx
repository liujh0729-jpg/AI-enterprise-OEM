/**
 * 曲线编辑器：把对象的 F-Curve 画成曲线，并支持拖拽关键点与 bezier 手柄。
 *
 * 曲线值来自 `evaluateFCurve` 采样；修改通过 `onSubmitKeypoint`
 * 交给上层写回文档。坐标系：x 是帧，y 是值（自动适配到数据范围）。
 */

import { createElement, useMemo, useRef, useState } from 'react'
import { evaluateFCurve } from '../../stage/domain/fcurve.ts'
import type { StageFCurve, StageFCurveKeypoint } from '../../../contract/stage.ts'
import { DEFAULT_TIME_VIEW, frameToX, xToFrameSnapped, zoomAt, type TimeView } from './frame-mapping.ts'
import styles from './timeline.module.css'

/** 曲线编辑器里的一条曲线：附带所属 Action 的 id（无 v2 动画时的派生曲线没有）。 */
export interface EditorCurve extends StageFCurve {
  readonly actionId?: string
}

export interface CurveEditorProps {
  readonly curves: readonly EditorCurve[]
  readonly frame: number
  readonly maxFrame: number
  readonly onSeek: (frame: number) => void
  /** 提交修改后的关键点：所属 Action id、dataPath、下标、新关键点。 */
  readonly onSubmitKeypoint?: (actionId: string | undefined, dataPath: string, index: number | undefined, keypoint: StageFCurveKeypoint) => void
}

const WIDTH = 900
const HEIGHT = 320
const COLORS = ['#79a6ff', '#ffb45c', '#8ce38c', '#ff7da8', '#c2a3ff', '#6fe3e1']

/** 三个控制点的三次贝塞尔求值（用于手柄预览）。 */
function bezierAt(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const u = 1 - t
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3
}

/** 渲染曲线编辑器。 */
export function CurveEditor(props: CurveEditorProps): ReturnType<typeof createElement> {
  const { curves, frame, maxFrame, onSeek, onSubmitKeypoint } = props
  const [view, setView] = useState<TimeView>({ ...DEFAULT_TIME_VIEW, zoom: 10 })
  const [drag, setDrag] = useState<{ curve: number; key: number; part: 'key' | 'left' | 'right' } | null>(null)
  const svg = useRef<SVGSVGElement>(null)

  const range = useMemo(() => {
    let min = Infinity
    let max = -Infinity
    for (const curve of curves) {
      for (const key of curve.keypoints) {
        min = Math.min(min, key.value, key.handleLeft?.value ?? key.value, key.handleRight?.value ?? key.value)
        max = Math.max(max, key.value, key.handleLeft?.value ?? key.value, key.handleRight?.value ?? key.value)
      }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: -1, max: 1 }
    if (max - min < 1e-6) return { min: min - 1, max: max + 1 }
    const pad = (max - min) * 0.1
    return { min: min - pad, max: max + pad }
  }, [curves])

  const valueToY = (value: number): number => HEIGHT - ((value - range.min) / (range.max - range.min)) * HEIGHT
  const yToValue = (y: number): number => range.min + ((HEIGHT - y) / HEIGHT) * (range.max - range.min)

  const pointer = (event: { clientX: number; clientY: number }): { x: number; y: number } => {
    const bounds = svg.current?.getBoundingClientRect()
    return { x: event.clientX - (bounds?.left ?? 0), y: event.clientY - (bounds?.top ?? 0) }
  }

  const onMove = (event: { clientX: number; clientY: number }): void => {
    if (!drag) return
    const { x, y } = pointer(event)
    const curve = curves[drag.curve]
    const keypoint = curve?.keypoints[drag.key]
    if (!curve || !keypoint || !onSubmitKeypoint) return
    const newFrame = Math.max(0, xToFrameSnapped(view, x))
    const value = yToValue(y)
    if (drag.part === 'key') {
      onSubmitKeypoint(curve.actionId, curve.dataPath, curve.index, { ...keypoint, frame: newFrame, value })
    } else if (drag.part === 'left') {
      onSubmitKeypoint(curve.actionId, curve.dataPath, curve.index, { ...keypoint, handleLeft: { frame: newFrame, value } })
    } else {
      onSubmitKeypoint(curve.actionId, curve.dataPath, curve.index, { ...keypoint, handleRight: { frame: newFrame, value } })
    }
  }

  const paths = curves.map(curve => {
    const parts: string[] = []
    for (let pixel = 0; pixel <= WIDTH; pixel += 3) {
      const frameAt = view.scroll + pixel / view.zoom
      const value = evaluateFCurve(curve, frameAt)
      parts.push(`${pixel === 0 ? 'M' : 'L'}${pixel},${valueToY(value).toFixed(2)}`)
    }
    return parts.join(' ')
  })

  const keyOf = (curve: EditorCurve, fallback: number): string =>
    `${curve.actionId ?? ''}\u0000${curve.dataPath}\u0000${curve.index ?? ''}\u0000${fallback}`

  return createElement('div', { className: styles.curveEditor },
    createElement('svg', {
      ref: svg,
      className: styles.curveCanvas,
      width: WIDTH,
      height: HEIGHT,
      viewBox: `0 0 ${WIDTH} ${HEIGHT}`,
      onPointerMove: onMove,
      onPointerUp: () => setDrag(null),
      onPointerLeave: () => setDrag(null),
      onWheel: (event: { deltaY: number; preventDefault: () => void }) => {
        event.preventDefault()
        setView(current => zoomAt(current, 0, event.deltaY < 0 ? 1.15 : 0.87))
      },
    },
    // 网格与当前帧竖线。
    ...Array.from({ length: 9 }, (_, i) => createElement('line', { key: `h${i}`, x1: 0, x2: WIDTH, y1: (HEIGHT / 8) * i, y2: (HEIGHT / 8) * i, className: styles.gridLine })),
    createElement('line', { x1: frameToX(view, frame), x2: frameToX(view, frame), y1: 0, y2: HEIGHT, className: styles.currentFrameLine }),
    // 曲线。
    ...paths.map((path, index) => createElement('path', { key: curves[index] ? keyOf(curves[index] as EditorCurve, index) : index, d: path, fill: 'none', stroke: COLORS[index % COLORS.length], strokeWidth: 1.5 })),
    // 关键点与手柄。
    ...curves.flatMap((curve, curveIndex) => curve.keypoints.flatMap((keypoint, keyIndex) => {
      const cx = frameToX(view, keypoint.frame)
      const cy = valueToY(keypoint.value)
      const items = [createElement('rect', {
        key: `${curveIndex}-${keyIndex}-key`,
        x: cx - 4,
        y: cy - 4,
        width: 8,
        height: 8,
        fill: COLORS[curveIndex % COLORS.length],
        className: styles.curveKey,
        onPointerDown: (event: { stopPropagation: () => void }) => {
          event.stopPropagation()
          setDrag({ curve: curveIndex, key: keyIndex, part: 'key' })
        },
      })]
      for (const side of ['left', 'right'] as const) {
        const handle = side === 'left' ? keypoint.handleLeft : keypoint.handleRight
        if (!handle) continue
        const hx = frameToX(view, handle.frame)
        const hy = valueToY(handle.value)
        items.push(createElement('line', { key: `${curveIndex}-${keyIndex}-${side}-line`, x1: cx, y1: cy, x2: hx, y2: hy, className: styles.handleLine }))
        items.push(createElement('circle', {
          key: `${curveIndex}-${keyIndex}-${side}-dot`,
          cx: hx,
          cy: hy,
          r: 3.5,
          className: styles.handleDot,
          onPointerDown: (event: { stopPropagation: () => void }) => {
            event.stopPropagation()
            setDrag({ curve: curveIndex, key: keyIndex, part: side })
          },
        }))
      }
      return items
    })),
    // 点击空白处移动播放头。
    createElement('rect', {
      x: 0,
      y: 0,
      width: WIDTH,
      height: HEIGHT,
      fill: 'transparent',
      onPointerDown: (event: { clientX: number; clientY: number }) => {
        if (drag) return
        const { x } = pointer(event)
        onSeek(Math.max(0, Math.min(maxFrame, xToFrameSnapped(view, x))))
      },
    }),
    ),
    createElement('div', { className: styles.curveLegend },
      ...curves.map((curve, index) => createElement('span', { key: keyOf(curve, index), className: styles.legendItem },
        createElement('span', { className: styles.legendSwatch, style: { background: COLORS[index % COLORS.length] } }),
        curve.dataPath,
      )),
    ),
    void bezierAt,
  )
}
