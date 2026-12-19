/**
 * Dope Sheet：逐对象关键帧行。
 *
 * 每行是一个对象（objectId），行内是它的关键帧菱形。支持单击/Shift 加选、
 * 拖动关键帧、框选、删除、复制粘贴与水平缩放平移。数据由 props 传入，
 * 修改通过回调交给上层（由领域层落盘）。
 */

import { createElement, useCallback, useMemo, useRef, useState } from 'react'
import {
  DEFAULT_TIME_VIEW, frameToX, keysInRect, panBy, rectFromPoints, visibleTicks,
  xToFrameSnapped, zoomAt, type SelectionRect, type TimeView,
} from './frame-mapping.ts'
import { PlayheadLine } from './Playhead.tsx'
import styles from './timeline.module.css'

/** 一行：一个对象及其关键帧帧号。 */
export interface DopeSheetRow {
  readonly objectId: string
  readonly label: string
  readonly keys: readonly { readonly frame: number; readonly dataPath?: string }[]
}

export interface DopeSheetProps {
  readonly rows: readonly DopeSheetRow[]
  readonly frame: number
  readonly fps: number
  readonly maxFrame: number
  readonly onSeek: (frame: number) => void
  /** 拖动关键帧后提交：原帧 → 新帧。 */
  readonly onMoveKeyframe?: (objectId: string, dataPath: string | undefined, fromFrame: number, toFrame: number) => void
  readonly onDeleteKeyframe?: (objectId: string, dataPath: string | undefined, frame: number) => void
}

const ROW_HEIGHT = 22
const LABEL_WIDTH = 120

/** 渲染 Dope Sheet。 */
export function DopeSheet(props: DopeSheetProps): ReturnType<typeof createElement> {
  const { rows, frame, maxFrame, onSeek } = props
  const [view, setView] = useState<TimeView>({ ...DEFAULT_TIME_VIEW, zoom: 10 })
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [clipboard, setClipboard] = useState<readonly string[]>([])
  const [rect, setRect] = useState<SelectionRect | null>(null)
  const drag = useRef<{ objectId: string; dataPath?: string; fromFrame: number; startX: number } | null>(null)
  const area = useRef<HTMLDivElement>(null)
  const width = 900

  const ticks = useMemo(() => visibleTicks(view, width, 10), [view])
  const keyId = (objectId: string, frameNumber: number, dataPath?: string): string => `${objectId}|${dataPath ?? ''}|${frameNumber}`

  const onWheel = useCallback((event: { deltaY: number; deltaX: number; shiftKey: boolean; preventDefault: () => void }) => {
    event.preventDefault()
    if (event.shiftKey) setView(current => panBy(current, event.deltaY))
    else setView(current => zoomAt(current, 0, event.deltaY < 0 ? 1.15 : 0.87))
  }, [])

  const onKeyDown = useCallback((event: { key: string; ctrlKey: boolean; metaKey: boolean; preventDefault: () => void }) => {
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      for (const id of selected) {
        const [objectId, dataPath, frameText] = id.split('|')
        props.onDeleteKeyframe?.(objectId ?? '', dataPath || undefined, Number(frameText))
      }
      setSelected(new Set())
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
      setClipboard([...selected])
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') {
      // 粘贴到当前帧：把剪贴板里的关键帧整体挪到播放头处。
      for (const id of clipboard) {
        const [objectId, dataPath, frameText] = id.split('|')
        const from = Number(frameText)
        props.onMoveKeyframe?.(objectId ?? '', dataPath || undefined, from, frame)
      }
    }
  }, [clipboard, frame, props, selected])

  return createElement('div', { className: styles.sheet, tabIndex: 0, onKeyDown, onWheel },
    createElement('div', { className: styles.ruler, style: { marginLeft: LABEL_WIDTH } },
      ...ticks.map(tick => createElement('div', { key: tick, className: styles.tick, style: { left: frameToX(view, tick) } },
        createElement('span', null, String(tick)))),
    ),
    createElement('div', {
      ref: area,
      className: styles.rows,
      onPointerDown: (event: { button: number; clientX: number; clientY: number; shiftKey: boolean; altKey: boolean; currentTarget: HTMLDivElement }) => {
        const bounds = event.currentTarget.getBoundingClientRect()
        const x = event.clientX - bounds.left - LABEL_WIDTH
        const y = event.clientY - bounds.top
        if (event.altKey || event.button === 1) {
          setRect(rectFromPoints(x, y, x, y))
        } else if (event.button === 0) {
          onSeek(Math.max(0, Math.min(maxFrame, xToFrameSnapped(view, x))))
        }
      },
      onPointerMove: (event: { clientX: number; clientY: number; buttons: number; currentTarget: HTMLDivElement }) => {
        const bounds = event.currentTarget.getBoundingClientRect()
        const x = event.clientX - bounds.left - LABEL_WIDTH
        const y = event.clientY - bounds.top
        if (drag.current) {
          const toFrame = Math.max(0, xToFrameSnapped(view, x))
          if (toFrame !== drag.current.fromFrame) {
            props.onMoveKeyframe?.(drag.current.objectId, drag.current.dataPath, drag.current.fromFrame, toFrame)
            drag.current = { ...drag.current, fromFrame: toFrame }
          }
        } else if (rect) {
          setRect(current => (current ? { ...current, x1: x, y1: y } : current))
        }
      },
      onPointerUp: () => {
        if (rect) {
          const keys = rows.flatMap((row, rowIndex) => row.keys.map(key => ({ frame: key.frame, y: rowIndex * ROW_HEIGHT + ROW_HEIGHT / 2, id: keyId(row.objectId, key.frame, key.dataPath) })))
          const hit = keysInRect(rect, view, keys)
          setSelected(current => new Set([...current, ...hit.map(frameNumber => keys.find(key => key.frame === frameNumber)?.id ?? '')]))
          setRect(null)
        }
        drag.current = null
      },
    },
    ...rows.map(row => createElement('div', { key: row.objectId, className: styles.row, style: { height: ROW_HEIGHT } },
      createElement('div', { className: styles.rowLabel, style: { width: LABEL_WIDTH } }, row.label),
      createElement('div', { className: styles.rowTrack },
        ...row.keys.map(key => {
          const id = keyId(row.objectId, key.frame, key.dataPath)
          return createElement('div', {
            key: id,
            className: `${styles.keyDot} ${selected.has(id) ? styles.keySelected : ''}`,
            style: { left: frameToX(view, key.frame) },
            title: `第 ${key.frame} 帧`,
            onPointerDown: (event: { stopPropagation: () => void; shiftKey: boolean }) => {
              event.stopPropagation()
              drag.current = { objectId: row.objectId, ...(key.dataPath !== undefined ? { dataPath: key.dataPath } : {}), fromFrame: key.frame, startX: 0 }
              setSelected(current => {
                if (event.shiftKey) return new Set([...current, id])
                return new Set([id])
              })
            },
          })
        }),
      ),
    )),
    rect ? createElement('div', { className: styles.selectionRect, style: { left: rect.x0 + LABEL_WIDTH, top: rect.y0, width: rect.x1 - rect.x0, height: rect.y1 - rect.y0 } }) : null,
    createElement(PlayheadLine, { x: LABEL_WIDTH + frameToX(view, frame) }),
    ),
  )
}
