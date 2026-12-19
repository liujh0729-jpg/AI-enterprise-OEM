/**
 * 序列编辑器：按通道显示视频/音频/图片/文字/场景片段。
 *
 * 片段是时间轴上的彩色条，可拖动平移、拖两端裁剪。
 * 数据由 props 传入，修改通过 `onChangeStrip` 回调交给上层。
 */

import { createElement, useRef, useState } from 'react'
import type { StageStrip, StageStripType } from '../../../contract/stage.ts'
import { DEFAULT_TIME_VIEW, frameToX, xToFrameSnapped, type TimeView } from './frame-mapping.ts'
import { PlayheadLine } from './Playhead.tsx'
import styles from './timeline.module.css'

export interface SequencerEditorProps {
  readonly strips: readonly StageStrip[]
  readonly frame: number
  readonly maxFrame: number
  readonly onSeek: (frame: number) => void
  readonly onChangeStrip?: (strip: StageStrip) => void
  readonly onSelectStrip?: (id: string) => void
  readonly selectedIds?: ReadonlySet<string>
}

const CHANNEL_HEIGHT = 26
const LABEL_WIDTH = 90

const STRIP_COLORS: Record<StageStripType, string> = {
  video: '#4a6fa5',
  audio: '#5c8a5c',
  image: '#8a6ba5',
  text: '#a58a4a',
  scene: '#a55c5c',
  color: '#666',
}

interface DragState {
  readonly id: string
  readonly mode: 'move' | 'left' | 'right'
  readonly startX: number
  readonly startFrame: number
  readonly endFrame: number
}

/** 渲染序列编辑器。 */
export function SequencerEditor(props: SequencerEditorProps): ReturnType<typeof createElement> {
  const { strips, frame, maxFrame, onSeek, onChangeStrip, onSelectStrip } = props
  const [view] = useState<TimeView>({ ...DEFAULT_TIME_VIEW, zoom: 8 })
  const [drag, setDrag] = useState<DragState | null>(null)
  const selected = props.selectedIds ?? new Set<string>()
  const container = useRef<HTMLDivElement>(null)
  const channels = Math.max(1, ...strips.map(strip => strip.channel + 1))

  const onPointerMove = (event: { clientX: number; buttons: number }): void => {
    if (!drag || !onChangeStrip) return
    const strip = strips.find(item => item.id === drag.id)
    if (!strip) return
    const deltaFrames = Math.round((event.clientX - drag.startX) / view.zoom)
    if (drag.mode === 'move') {
      const span = drag.endFrame - drag.startFrame
      const start = Math.max(0, drag.startFrame + deltaFrames)
      onChangeStrip({ ...strip, startFrame: start, endFrame: start + span })
    } else if (drag.mode === 'left') {
      onChangeStrip({ ...strip, startFrame: Math.max(0, Math.min(drag.endFrame - 1, drag.startFrame + deltaFrames)) })
    } else {
      onChangeStrip({ ...strip, endFrame: Math.max(drag.startFrame + 1, drag.endFrame + deltaFrames) })
    }
  }

  return createElement('div', { ref: container, className: styles.sequencer, onPointerMove, onPointerUp: () => setDrag(null), onPointerLeave: () => setDrag(null) },
    ...Array.from({ length: channels }, (_, channel) => createElement('div', { key: channel, className: styles.seqRow, style: { height: CHANNEL_HEIGHT } },
      createElement('div', { className: styles.rowLabel, style: { width: LABEL_WIDTH } }, `通道 ${channel}`),
      createElement('div', {
        className: styles.seqTrack,
        onPointerDown: (event: { clientX: number; button: number }) => {
          if (event.button === 0) onSeek(Math.max(0, Math.min(maxFrame, xToFrameSnapped(view, event.clientX))))
        },
      },
      ...strips.filter(strip => strip.channel === channel).map(strip => {
        const left = frameToX(view, strip.startFrame)
        const right = frameToX(view, strip.endFrame)
        return createElement('div', {
          key: strip.id,
          className: `${styles.strip} ${selected.has(strip.id) ? styles.stripSelected : ''}`,
          style: { left, width: Math.max(4, right - left), background: STRIP_COLORS[strip.type] },
          title: `${strip.name ?? strip.type} · ${strip.startFrame}–${strip.endFrame}`,
          onPointerDown: (event: { stopPropagation: () => void; clientX: number }) => {
            event.stopPropagation()
            onSelectStrip?.(strip.id)
            setDrag({ id: strip.id, mode: 'move', startX: event.clientX, startFrame: strip.startFrame, endFrame: strip.endFrame })
          },
        },
        createElement('div', {
          className: `${styles.stripHandle} ${styles.stripHandleLeft}`,
          onPointerDown: (event: { stopPropagation: () => void; clientX: number }) => {
            event.stopPropagation()
            setDrag({ id: strip.id, mode: 'left', startX: event.clientX, startFrame: strip.startFrame, endFrame: strip.endFrame })
          },
        }),
        createElement('span', { className: styles.stripLabel }, strip.name ?? strip.type),
        createElement('div', {
          className: `${styles.stripHandle} ${styles.stripHandleRight}`,
          onPointerDown: (event: { stopPropagation: () => void; clientX: number }) => {
            event.stopPropagation()
            setDrag({ id: strip.id, mode: 'right', startX: event.clientX, startFrame: strip.startFrame, endFrame: strip.endFrame })
          },
        }),
        )
      }),
      ),
    )),
    createElement(PlayheadLine, { x: LABEL_WIDTH + frameToX(view, frame) }),
  )
}
