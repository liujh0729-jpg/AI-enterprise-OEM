/**
 * 达人建联（原独立卡片，现为「新媒体矩阵运营」的子功能）：
 * 对接 AIworkin 建联资源，需配置 AIPDD API Key。
 *
 * 复用 MarketingService 既有的 connections 方法（分类检索、字典筛选、地区级联、
 * 联系方式按需拉取、一键新增到达人库），面板入口从主页卡片移到了本卡片的子导航。
 */
import type { HubModule } from './hub.ts'

/** 由 service 注入的建联能力面（取自 MarketingService 的既有实现）。 */
export interface TalentBridge {
  meta: () => Promise<unknown>
  resources: (query: Record<string, unknown>) => Promise<unknown>
  contact: (sourceType: string, resourceId: string) => Promise<Record<string, string>>
  add: (body: Record<string, unknown>) => Promise<unknown>
}

export function createTalentModule (bridge: TalentBridge): HubModule {
  return {
    name: 'talent',
    actions: ['talent'],
    read: async (_deps, action, query) => {
      if (action === 'talent/meta') return bridge.meta()
      if (action === 'talent') {
        const input: Record<string, unknown> = {}
        query.forEach((value, key) => { input[key] = value })
        return bridge.resources(input)
      }
      if (action === 'talent/contact') {
        return bridge.contact(query.get('sourceType') || 'profile', query.get('id') || '')
      }
      throw new Error('接口不存在')
    },
    write: async (_deps, action, body) => {
      if (action === 'talent/add') return bridge.add(body)
      throw new Error('接口不存在')
    },
  }
}
