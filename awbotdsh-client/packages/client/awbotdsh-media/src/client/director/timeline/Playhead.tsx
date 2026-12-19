/**
 * 播放头与播放控制条。
 *
 * 播放头可拖动；控制条给播放/暂停、逐帧、回开头与循环开关。
 * 全部状态由 props 传入，组件只报告意图。
 */

import { createElement, useRef } from 'react'
import styles from './timeline.module.css'

export interface PlayheadProps {
  readonly frame: number
  readonly fps: number
  readonly playing: boolean
  readonly loop: boolean
  readonly maxFrame: number
  readonly onSeek: (frame: number) => void
  readonly onPlay: (playing: boolean) => void
  readonly onLoop: (loop: boolean) => void
}

/** 播放控制条：播放/暂停、上一帧、下一帧、回开头、循环、当前帧。 */
export function Playhead({ frame, fps, playing, loop, maxFrame, onSeek, onPlay, onLoop }: PlayheadProps): ReturnType<typeof createElement> {
  const slider = useRef<HTMLInputElement>(null)
  return createElement('div', { className: styles.transport },
    createElement('button', { type: 'button', className: styles.iconButton, title: '回到开头', onClick: () => onSeek(0) }, '⏮'),
    createElement('button', { type: 'button', className: styles.iconButton, title: '上一帧', onClick: () => onSeek(Math.max(0, frame - 1)) }, '◀'),
    createElement('button', {
      type: 'button',
      className: styles.iconButton,
      title: playing ? '暂停 (Space)' : '播放 (Space)',
      onClick: () => onPlay(!playing),
    }, playing ? '⏸' : '▶'),
    createElement('button', { type: 'button', className: styles.iconButton, title: '下一帧', onClick: () => onSeek(Math.min(maxFrame, frame + 1)) }, '▶|'),
    createElement('input', {
      ref: slider,
      className: styles.scrub,
      type: 'range',
      min: 0,
      max: Math.max(1, maxFrame),
      value: Math.min(frame, maxFrame),
      onChange: (event: { currentTarget: HTMLInputElement }) => onSeek(Number(event.currentTarget.value)),
    }),
    createElement('button', {
      type: 'button',
      className: `${styles.iconButton} ${loop ? styles.iconActive : ''}`,
      title: '循环播放',
      onClick: () => onLoop(!loop),
    }, '⟳'),
    createElement('span', { className: styles.frameLabel }, `${frame} / ${maxFrame} · ${fps}fps`),
  )
}

/** 时间轴内容上的竖向播放头线。 */
export function PlayheadLine({ x, label }: { readonly x: number; readonly label?: string }): ReturnType<typeof createElement> {
  return createElement('div', { className: styles.playheadLine, style: { left: x } },
    label !== undefined ? createElement('span', { className: styles.playheadLabel }, label) : null,
  )
}
