/**
 * LightX2V 运行时目录：移植自 AIPDD `aipdd-local-service/src/lightx2v_runtime.rs`。
 *
 * 这里的值是协议常量（端口、服务 id、能力码、工具规格），不是可调参数：
 * 它们必须与 LightX2V 服务端和平台派单的任务类型码一致。
 */

/** 服务端口与地址。 */
export const LIGHTX2V_DEFAULT_PORT = 18752
export const LIGHTX2V_BASE_URL = `http://127.0.0.1:${LIGHTX2V_DEFAULT_PORT}`
export const LIGHTX2V_SERVICE_ID = 'lightx2v-python'
export const LIGHTX2V_ADAPTER_CODE = 'lightx2v_python'

/** 四种工具对应的能力码。 */
export const LIGHTX2V_CAPABILITY_CODES = Object.freeze({
  wan22I2vA14b4step: 'aipdd_lightx2v_wan22_i2v_a14b_4step',
  seedvr23bSr720p: 'aipdd_lightx2v_seedvr2_3b_sr_720p',
  seedvr23bSr: 'aipdd_lightx2v_seedvr2_3b_sr',
  ltx23DistilledFp8I2av: 'aipdd_lightx2v_ltx23_distilled_fp8_i2av',
})

/** LightX2V 工具名。 */
export type Lightx2vTool = keyof typeof LIGHTX2V_CAPABILITY_CODES

/** 默认工具：SeedVR2 720p 超分（与参考实现一致）。 */
export const LIGHTX2V_DEFAULT_TOOL: Lightx2vTool = 'seedvr23bSr720p'

/** 工具规格：模型类、任务、模型目录、配置、输出模态。 */
export interface Lightx2vToolSpec {
  readonly tool: Lightx2vTool
  readonly toolId: string
  readonly capabilityCode: string
  readonly modelClass: string
  readonly task: string
  readonly modelPath: string
  readonly configJson: string
  readonly displayModelClass: string
  readonly variant: string
  readonly outputModalities: readonly string[]
}

/** 全部工具规格；路径中的 `{dataRoot}` / `{workDir}` 由调用方替换。 */
export const LIGHTX2V_TOOL_SPECS: Readonly<Record<Lightx2vTool, Lightx2vToolSpec>> = {
  wan22I2vA14b4step: {
    tool: 'wan22I2vA14b4step', toolId: 'wan22_i2v_a14b_4step',
    capabilityCode: LIGHTX2V_CAPABILITY_CODES.wan22I2vA14b4step,
    modelClass: 'wan2.2', task: 'i2v',
    modelPath: '{dataRoot}/models/store/lightx2v/wan2.2/i2v-a14b-4step',
    configJson: '{workDir}/vendor/lightx2v/configs/wan22/wan_moe_i2v_4090.json',
    displayModelClass: 'wan2.2_moe', variant: 'a14b_4step_bf16_480p', outputModalities: ['video'],
  },
  seedvr23bSr720p: {
    tool: 'seedvr23bSr720p', toolId: 'seedvr2_3b_sr_720p',
    capabilityCode: LIGHTX2V_CAPABILITY_CODES.seedvr23bSr720p,
    modelClass: 'seedvr2', task: 'sr',
    modelPath: '{dataRoot}/models/store/lightx2v/seedvr2/seedvr2-3b',
    configJson: '{workDir}/vendor/lightx2v/configs/seedvr/seedvr2_3b_720p.json',
    displayModelClass: 'seedvr2', variant: 'seedvr2_3b_sr_720p', outputModalities: ['video', 'image'],
  },
  seedvr23bSr: {
    tool: 'seedvr23bSr', toolId: 'seedvr2_3b_sr',
    capabilityCode: LIGHTX2V_CAPABILITY_CODES.seedvr23bSr,
    modelClass: 'seedvr2', task: 'sr',
    modelPath: '{dataRoot}/models/store/lightx2v/seedvr2/seedvr2-3b',
    configJson: '{workDir}/vendor/lightx2v/configs/seedvr/seedvr2_3b.json',
    displayModelClass: 'seedvr2', variant: 'seedvr2_3b_sr_1080p', outputModalities: ['video', 'image'],
  },
  ltx23DistilledFp8I2av: {
    tool: 'ltx23DistilledFp8I2av', toolId: 'ltx23_distilled_fp8_i2av',
    capabilityCode: LIGHTX2V_CAPABILITY_CODES.ltx23DistilledFp8I2av,
    modelClass: 'ltx2', task: 'i2av',
    modelPath: '{dataRoot}/models/store/lightx2v/ltx2.3/distilled-fp8',
    configJson: '{workDir}/vendor/lightx2v/configs/ltx2/ltx2_3_distill_fp8_offload.json',
    displayModelClass: 'ltx2', variant: 'ltx2.3_distilled_fp8_i2av', outputModalities: ['video', 'audio'],
  },
}

/** 各工具需要的模型文件。 */
export const LIGHTX2V_REQUIRED_FILES: Readonly<Record<Lightx2vTool, readonly string[]>> = {
  seedvr23bSr720p: ['seedvr2_ema_3b.pth', 'ema_vae.pth', 'pos_emb.pt', 'neg_emb.pt'],
  seedvr23bSr: ['seedvr2_ema_3b.pth', 'ema_vae.pth', 'pos_emb.pt', 'neg_emb.pt'],
  ltx23DistilledFp8I2av: ['ltx-2.3-22b-distilled-fp8.safetensors'],
  wan22I2vA14b4step: [],
}

/**
 * 能力码对应的工具。
 * @param code - 平台能力码。
 * @returns 匹配的工具；未知码为 undefined。
 */
export function lightx2vToolForCapability(code: string): Lightx2vTool | undefined {
  return (Object.keys(LIGHTX2V_CAPABILITY_CODES) as Lightx2vTool[])
    .find((tool) => LIGHTX2V_CAPABILITY_CODES[tool] === code)
}

/**
 * 把 `{dataRoot}` / `{workDir}` 占位符替换成实际路径。
 * @param template - 规格里的路径模板。
 * @param values - 两个根目录。
 * @returns 实际路径。
 */
export function expandSpecPath(template: string, values: { dataRoot: string; workDir: string }): string {
  return template.replaceAll('{dataRoot}', values.dataRoot).replaceAll('{workDir}', values.workDir)
}
