/**
 * NLA 编辑器：非线性动画轨道与片段。
 *
 * 每条轨道是一行，片段按时间区间画成块；轨道可静音/独奏。
 * 修改通过回调交给上层。
 */

import { createElement } from 'react'
import type { StageNlaTrack } from '../../../contract/stage.ts'
import { DEFAULT_TIME_VIEW, frameToX, type TimeView } from './frame-mapping.ts'
import { PlayheadLine } from './Playhead.tsx'
import styles from './timeline.module.css'

export interface NlaEditorProps {
  readonly tracks: readonly StageNlaTrack[]
  readonly frame: number
  readonly onSeek: (frame: number) => void
  readonly onToggleMute?: (trackId: string) => void
  readonly onToggleSolo?: (trackId: string) => void
  /** 拖动片段：轨道 id、片段 id、新起止帧。 */
  readonly onMoveStrip?: (trackId: string, stripId: string, startFrame: number, endFrame: number) => void
}

const TRACK_HEIGHT = 28
const LABEL_WIDTH = 110
const view: TimeView = { ...DEFAULT_TIME_VIEW, zoom: 8 }

/** 渲染 NLA 编辑器。 */
export function NlaEditor({ tracks, frame, onSeek, onToggleMute, onToggleSolo, onMoveStrip }: NlaEditorProps): ReturnType<typeof createElement> {
  return createElement('div', { className: styles.nla },
    ...tracks.map(track => createElement('div', { key: track.id, className: styles.nlaRow, style: { height: TRACK_HEIGHT } },
      createElement('div', { className: styles.rowLabel, style: { width: LABEL_WIDTH } },
        createElement('button', { type: 'button', className: `${styles.miniToggle} ${track.muted ? styles.iconActive : ''}`, title: '静音', onClick: () => onToggleMute?.(track.id) }, 'M'),
        createElement('button', { type: 'button', className: `${styles.miniToggle} ${track.solo ? styles.iconActive : ''}`, title: '独奏', onClick: () => onToggleSolo?.(track.id) }, 'S'),
        createElement('span', { className: styles.nlaName }, track.name),
      ),
      createElement('div', {
        className: styles.seqTrack,
        onPointerDown: (event: { clientX: number; button: number }) => {
          if (event.button === 0) onSeek(Math.max(0, Math.round(event.clientX / view.zoom)))
        },
      },
      ...track.strips.map(strip => {
        const left = frameToX(view, strip.startFrame)
        const width = Math.max(4, frameToX(view, strip.endFrame) - left)
        return createElement('div', {
          key: strip.id,
          className: `${styles.strip} ${strip.muted ? styles.stripMuted : ''}`,
          style: { left, width, background: '#6b7aa5' },
          title: `${strip.actionId} · ${strip.startFrame}–${strip.endFrame}`,
          draggable: true,
          onDragEnd: (event: { clientX: number }) => {
            const delta = Math.round((event.clientX - left) / view.zoom)
            onMoveStrip?.(track.id, strip.id, Math.max(0, strip.startFrame + delta), Math.max(1, strip.endFrame + delta))
          },
        }, strip.actionId)
      }),
      ),
    )),
    createElement(PlayheadLine, { x: LABEL_WIDTH + frameToX(view, frame) }),
  )
}
