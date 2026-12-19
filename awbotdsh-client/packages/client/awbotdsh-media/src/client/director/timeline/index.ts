/**
 * 时间轴编辑器组的公开入口。
 */

export {
  DEFAULT_TIME_VIEW, clamp, fitRange, frameToX, hitKeyframe, keysInRect, panBy, rectContainsPoint,
  rectFromPoints, tickStep, visibleTicks, xToFrame, xToFrameSnapped, zoomAt,
  type SelectionRect, type TimeView,
} from './frame-mapping.ts'
export { Playhead, PlayheadLine, type PlayheadProps } from './Playhead.tsx'
export { DopeSheet, type DopeSheetProps, type DopeSheetRow } from './DopeSheet.tsx'
export { CurveEditor, type CurveEditorProps, type EditorCurve } from './CurveEditor.tsx'
export { SequencerEditor, type SequencerEditorProps } from './SequencerEditor.tsx'
export { NlaEditor, type NlaEditorProps } from './NlaEditor.tsx'
export { MarkerEditor, type MarkerEditorProps } from './MarkerEditor.tsx'
