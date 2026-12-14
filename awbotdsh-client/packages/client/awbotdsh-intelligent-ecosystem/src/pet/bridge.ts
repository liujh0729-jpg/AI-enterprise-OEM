/**
 * 灵宠通道（设计 §2.2、§4）：把宿主上真正存在的模型网关、工具、审批等能力探测出来交给
 * 灵宠运行时；缺哪条能力就如实降级，不扩大宿主的权限边界。
 *
 * 与并入前的差异只有一处：Sky 通道不再自带设备令牌库，统一读宿主的 AIPDD API Key
 * （与供需域同一份凭据）。Key 未配置时不伪造令牌，平台会按 401 拒绝，适配层照实回错。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/pet/bridge
 */
import type { Context } from '@deepseek-ai/cordis'
import { createPetAdapter, type PetAdapter, type PetAdapterOptions } from './adapter.ts'
import { AIWORKIN_DEFAULT_BASE_URL, resolveSupplyKey } from '../supply/public.ts'

/**
 * Sky 通道的默认凭据来源：平台地址与供需域同源，Key 走宿主凭据服务。
 * @param ctx - 宿主上下文。
 * @returns Sky 通道配置；没有 Key 时返回 `null`，请求会按无凭据发出并如实失败。
 */
function defaultSky (ctx: Context): NonNullable<PetAdapterOptions['sky']> {
  return {
    baseUrl: process.env.AIWORKIN_BASE_URL?.trim() || AIWORKIN_DEFAULT_BASE_URL,
    mcpKey: () => resolveSupplyKey(ctx).catch(() => null),
  }
}

/**
 * 创建灵宠通道：沿用适配层的探测与降级语义，未接入的宿主能力在 `seams` 里为 `false`。
 *
 * 审批必须由宿主 UI 完成，没有可寻址的 Agent 时 {@link PetAdapter.askApproval} 如实拒绝
 * （`PET_APPROVAL_UNAVAILABLE`），不会静默放行 R2/R3 动作。本函数不启动任何定时器或会话。
 * @param ctx - 宿主上下文。
 * @param options - 模型解析与 Sky 通道覆盖；省略时 Sky 通道读 AIPDD Key。
 * @returns 灵宠适配层；`seams` 供运行时决定哪些能力可用。
 */
export function createPetBridge (ctx: Context, options: PetAdapterOptions = {}): PetAdapter {
  return createPetAdapter(ctx, { ...options, sky: options.sky ?? defaultSky(ctx) })
}
