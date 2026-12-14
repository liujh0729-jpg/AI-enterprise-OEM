import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-skill'
import * as api from './gateway.js'
import * as compute from './compute/client.js'
import { resolveComputeSource } from './compute/sources.js'
import { responseAttempts } from './self-heal.js'
import * as volc from './volc/engine.js'
import { AIPDD_SKILL_CONTENT, AIPDD_SKILL_DESCRIPTION, AIPDD_SKILL_NAME } from './skill.js'
import { aipddTools } from './tools/index.js'

/** AIPDD 多模态与算力请求内核，经 Cordis 共享给其他 Host 插件。 */
export interface AipddMediaService {
  readonly api: typeof api
  readonly volc: typeof volc
  readonly compute: {
    readonly json: typeof compute.computeJson
    readonly response: typeof compute.computeResponse
    readonly resolveSource: typeof resolveComputeSource
    readonly listModels: typeof compute.listComputeModels
    /** Attempts a self-healed response took, so per-request billed callers can disclose retries. */
    readonly attempts: typeof responseAttempts
  }
}


export const inject = ['tools', 'credentials', 'skills']

/**
 * Register the AIPDD multimodal tools and the model-invocable routing skill.
 * Keys are read at call time, so configuring one unlocks its capability group without a restart.
 * @param ctx - Host context providing tools, credentials and skills.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.provide('aipddMedia', {
    api,
    volc,
    compute: {
      json: compute.computeJson,
      response: compute.computeResponse,
      resolveSource: resolveComputeSource,
      listModels: compute.listComputeModels,
      attempts: responseAttempts,
    },
  }))
  for (const definition of aipddTools(ctx)) ctx.effect(() => ctx.tools.register(definition))
  ctx.effect(() => ctx.skills.register({
    name: AIPDD_SKILL_NAME,
    description: AIPDD_SKILL_DESCRIPTION,
    source: 'runtime',
    content: AIPDD_SKILL_CONTENT,
    whenToUse: '用户要生成或处理文本、图片、视频、音频，做字幕擦除/切片/抠图/转码/画质增强，或选择 AIPDD、MediaKit、Seedance、Seedream、本系统算力广场、NewAPI 算力时使用。',
  }))
  ctx.logger.info('AIPDD 多模态与算力已启用：AIPDD + MediaKit + ARK + 本系统算力广场(plaza) + NewAPI')
}
