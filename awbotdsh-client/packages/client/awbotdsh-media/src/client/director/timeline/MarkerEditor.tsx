/**
 * 标记编辑器：时间轴标记的列表与刻度标记。
 *
 * 标记是命名的时间点（可带颜色），用于对齐事件（如镜头切点、对白）。
 */

import { createElement } from 'react'
import type { StageMarker } from '../../../contract/stage.ts'
import { DEFAULT_TIME_VIEW, frameToX, type TimeView } from './frame-mapping.ts'
import { PlayheadLine } from './Playhead.tsx'
import styles from './timeline.module.css'

export interface MarkerEditorProps {
  readonly markers: readonly StageMarker[]
  readonly frame: number
  readonly onSeek: (frame: number) => void
  readonly onAddMarker?: (frame: number) => void
  readonly onRemoveMarker?: (frame: number) => void
  readonly onRenameMarker?: (frame: number, name: string) => void
}

const view: TimeView = { ...DEFAULT_TIME_VIEW, zoom: 8 }

/** 渲染标记编辑器。 */
export function MarkerEditor({ markers, frame, onSeek, onAddMarker, onRemoveMarker, onRenameMarker }: MarkerEditorProps): ReturnType<typeof createElement> {
  return createElement('div', { className: styles.markers },
    createElement('div', { className: styles.markerBar },
      createElement('button', { type: 'button', className: styles.iconButton, onClick: () => onAddMarker?.(frame) }, '+ 标记'),
      createElement('span', { className: styles.frameLabel }, `当前第 ${frame} 帧`),
    ),
    createElement('div', { className: styles.markerTrack, onPointerDown: (event: { clientX: number; button: number }) => { if (event.button === 0) onSeek(Math.max(0, Math.round(event.clientX / view.zoom))) } },
      ...markers.map(marker => createElement('div', {
        key: `${marker.frame}-${marker.name}`,
        className: styles.marker,
        style: { left: frameToX(view, marker.frame), borderColor: marker.color ?? '#e0a35c' },
        title: `${marker.name} @ ${marker.frame}`,
      },
      createElement('span', { className: styles.markerLabel }, marker.name),
      createElement('button', {
        type: 'button',
        className: styles.markerClose,
        title: '删除标记',
        onClick: (event: { stopPropagation: () => void }) => { event.stopPropagation(); onRemoveMarker?.(marker.frame) },
      }, '×'),
      )),
      createElement(PlayheadLine, { x: frameToX(view, frame) }),
    ),
    createElement('div', { className: styles.markerList },
      ...markers.map(marker => createElement('div', { key: `${marker.frame}-${marker.name}`, className: styles.markerRow },
        createElement('span', { className: styles.markerFrame }, String(marker.frame)),
        createElement('input', {
          className: styles.markerInput,
          value: marker.name,
          onChange: (event: { currentTarget: HTMLInputElement }) => onRenameMarker?.(marker.frame, event.currentTarget.value),
          onFocus: () => onSeek(marker.frame),
        }),
      )),
    ),
  )
}
