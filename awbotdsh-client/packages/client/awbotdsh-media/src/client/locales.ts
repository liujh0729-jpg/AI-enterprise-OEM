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
  'page.imageEditor': 'AI 图像创作',
  'page.tools': '音视频工具',
  'page.canvas': '影视画布',
  'page.auto': 'AI 剪映自动化',
  'page.pro3d': '3D',
  'page.comfyui': 'ComfyUI',
  'page.stage': '3D',
  'page.garment': '3D 服装设计',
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
  'page.imageEditor': 'AI image studio',
  'page.tools': 'Video & audio tools',
  'page.canvas': 'Film canvas',
  'page.auto': 'AI CapCut automation',
  'page.pro3d': '3D',
  'page.comfyui': 'ComfyUI',
  'page.stage': '3D',
  'page.garment': '3D garment design',
} satisfies Record<CreationKey, string>

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'awbotdsh-media': CreationKey
  }
}
