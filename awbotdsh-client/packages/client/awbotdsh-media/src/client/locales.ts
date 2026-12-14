import { toolboxEn, toolboxZh } from './toolbox/locales.js'

export const NS = 'awbotdsh-media'

export const zh = {
  ...toolboxZh,
  'title': '创作',
  'sidebar.title': '创作',
  'workbench.title': '创作工作台',
  'workbench.back': '返回工作台',
  'comfyui.title': 'ComfyUI 工作台',
  'settings.title': '创作设置',
  'directoryRow.label': '创作项目目录',
  'directoryRow.default': '默认：$DSH_HOME/awbotdsh-media/projects',
  'directoryRow.save': '保存',
  'directoryRow.reset': '恢复默认',
  'directoryRow.browse': '选择目录',
  'directoryRow.saved': '已保存',
  'directoryRow.failed': '保存失败，请重试',
} satisfies Record<string, string>

/** 文案键集合：本包内部与调用方都应使用这个名字。 */
export type CreationKey = keyof typeof zh

/**
 * 旧名，新代码使用 {@link CreationKey}。
 * @deprecated 仅为兼容既有调用方保留。
 */
export type DramaKey = CreationKey

export const en = {
  ...toolboxEn,
  'title': 'Create',
  'sidebar.title': 'Create',
  'workbench.title': 'Create workspace',
  'workbench.back': 'Back to workspace',
  'comfyui.title': 'ComfyUI workspace',
  'settings.title': 'Create settings',
  'directoryRow.label': 'Create project directory',
  'directoryRow.default': 'Default: $DSH_HOME/awbotdsh-media/projects',
  'directoryRow.save': 'Save',
  'directoryRow.reset': 'Reset to default',
  'directoryRow.browse': 'Choose directory',
  'directoryRow.saved': 'Saved',
  'directoryRow.failed': 'Save failed, please retry',
} satisfies Record<CreationKey, string>

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'awbotdsh-media': CreationKey
  }
}
