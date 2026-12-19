/**
 * 渲染/导出工作区的公开入口。
 */

export { ExportDialog, type ExportDialogProps } from './ExportDialog.tsx'
export { RenderWorkspace, type RenderHistoryEntry, type RenderProgress, type RenderWorkspaceProps } from './RenderWorkspace.tsx'
export {
  BITRATE_RANGE,
  CODECS,
  CODEC_LABELS,
  CONTAINERS,
  CONTAINER_LABELS,
  EXPORT_FORMATS,
  FILE_NAME_TOKENS,
  FPS_RANGE,
  RESOLUTION_PRESETS,
  RESOLUTION_RANGE,
  WHITE_MODEL_LEVELS,
  containerOptionsFor,
  draftFromSettings,
  draftToSettings,
  expandFileNamePattern,
  fileExtension,
  formatBitrate,
  framesToSeconds,
  isCodecContainerValid,
  recommendedBitrateKbps,
  resolutionPreset,
  resolveResolution,
  sanitizeFileSegment,
  suggestContainer,
  validateFrameRange,
  type ExportDraft,
  type ExportDraftSettings,
  type FileNameToken,
  type FileNameValues,
  type FrameRangeResult,
  type ResolutionPreset,
} from './export-presets.ts'
