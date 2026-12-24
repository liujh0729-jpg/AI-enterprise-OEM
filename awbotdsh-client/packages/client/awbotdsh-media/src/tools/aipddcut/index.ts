/**
 * AIPDDCut 本地剪辑上下文的公共出口：草稿、项目、预设、模板、自动化、编辑器与工具定义。
 * 各文件仍是实现边界；这里只做再聚合，不改变任何行为。
 */
export * from './types.js'
export * from './paths.js'
export * from './media.js'
export * from './draft.js'
export * from './install.js'
export * from './project.js'
export * from './library.js'
export * from './presets.js'
export * from './templates.js'
export * from './plan-check.js'
export * from './version-compat.js'
export * from './job-state.js'
export * from './skill.js'
export * from './tools.js'

// 以下模块重复导出 types / templates 中的同名符号（历史转出口），barrel 只保留唯一来源。
export {
  editorCandidates,
  detectEditor,
  detectEditors,
  editorTargets,
  macAppBundle,
  launchEditor,
  type DetectedEditor,
} from './editor.js'

export type {
  AutomationTemplate,
  AutomationInput,
  AutomationSegment,
  AutomationPlan,
  AutomationProgress,
  AutomationRecord,
} from './automation-types.js'

export {
  aspectSize,
  normalizeAutomationInput,
  probeAutomationAssets,
  buildPlanPrompt,
  normalizePlan,
  planAutomation,
  replanSegment,
  buildAutomationDraft,
  previewSkipReason,
  renderAutomationPreview,
  reviewAutomationPreview,
  automationRoot,
  newAutomationId,
  safeAutomationId,
  automationPhaseLabel,
  createAutomationRecord,
  saveAutomationRecord,
  loadAutomationRecord,
  listAutomationRecords,
  listRecentAutomationRecords,
  previewFileOf,
  openAutomationEditor,
  resumeAutomation,
  type AutomationAsset,
  type BuildAutomationResult,
  type PreviewAutomationResult,
  type ResumeAutomationStep,
  type ResumeAutomationResult,
  type ResumeAutomationOptions,
} from './automation.js'
