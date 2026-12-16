/**
 * 「AI Agent」面字典：按钮文案与少量界面提示。中英双语，术语与
 * AWBotDSH 其他插件一致。
 */

export const NS = 'awbotdshAiSurface'

export const zh = {
  'button.process': 'AI Agent',
  'button.close': '关闭',
  'button.noSession': '先在左侧打开一个会话，才能让 AI Agent 处理这个页面',
  'tab.title': 'AI Agent',
} satisfies Record<string, string>

export const en = {
  'button.process': 'AI Agent',
  'button.close': 'Close',
  'button.noSession': 'Open a session on the left before asking the AI Agent to process this page',
  'tab.title': 'AI Agent',
} satisfies Record<string, string>

export type AiSurfaceKey = keyof typeof zh
