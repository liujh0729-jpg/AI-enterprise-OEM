/** Translation of renderer keyboard and composition events into editable native document input. */
import type { OfficeDocumentInput } from '../types.ts'

/** The subset of a renderer key event that decides whether it types text. */
export interface KeyStroke {
  readonly key: string
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly altKey: boolean
  readonly isComposing: boolean
}

/**
 * Translate one key event that carries a printable character into a native key input. Modified keys stay with the
 * renderer, which owns shortcuts; an in-progress composition commits through the composition channel instead.
 * @param stroke - Key event fields of the focused canvas or preview.
 * @returns The key press to deliver, or undefined when the renderer keeps the event.
 */
export function typedCharacter(stroke: KeyStroke): OfficeDocumentInput | undefined {
  if (stroke.isComposing || stroke.ctrlKey || stroke.metaKey || stroke.altKey) return undefined
  if (Array.from(stroke.key).length !== 1) return undefined
  const character = stroke.key.codePointAt(0)
  if (character === undefined || character === 0) return undefined
  return { op: 'key', type: 0, character, key: 0 }
}

/**
 * Read one clipboard payload as a native paste.
 * @param plain - Plain-text clipboard content.
 * @param html - Rich clipboard content, used when present so native formatting survives.
 * @returns The paste to deliver, or undefined for an empty clipboard.
 */
export function pastedText(plain: string, html: string): OfficeDocumentInput | undefined {
  if (html.length > 0) return { op: 'paste', mime: 'text/html', text: html }
  if (plain.length > 0) return { op: 'paste', mime: 'text/plain;charset=utf-8', text: plain }
  return undefined
}
