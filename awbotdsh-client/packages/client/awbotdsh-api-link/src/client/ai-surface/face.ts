/**
 * AI 处理面的声明合并：本插件的语言命名空间。
 *
 * 只有类型，没有运行时。页面 kind 的标签导航参数由消费者在自己的包里对
 * `SidebarRightTabParamsMap` 声明合并（与 terminal 等内置类型同一模式）。
 */
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AiSurfaceKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** 「AI 处理」按钮与标签文案。 */
    awbotdshAiSurface: AiSurfaceKey
  }
}
