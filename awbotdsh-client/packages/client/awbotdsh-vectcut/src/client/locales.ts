export const NS = 'awbotdsh-vectcut'

export const zh = {
  'directoryRow.label': 'VectCut 项目与草稿目录',
  'directoryRow.default': '默认：$DSH_HOME/awbotdsh-vectcut',
  'directoryRow.save': '保存',
  'directoryRow.reset': '恢复默认',
  'directoryRow.saved': '已保存',
  'directoryRow.failed': '保存失败，请重试',
  'directoryRow.browse': '选择目录',
} satisfies Record<string, string>

export type VectCutKey = keyof typeof zh

export const en = {
  'directoryRow.label': 'VectCut project and draft directory',
  'directoryRow.default': 'Default: $DSH_HOME/awbotdsh-vectcut',
  'directoryRow.save': 'Save',
  'directoryRow.reset': 'Reset to default',
  'directoryRow.saved': 'Saved',
  'directoryRow.failed': 'Save failed, please retry',
  'directoryRow.browse': 'Choose directory',
} satisfies Record<VectCutKey, string>

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'awbotdsh-vectcut': VectCutKey
  }
}
