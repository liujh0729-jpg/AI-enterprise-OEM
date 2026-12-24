import { VOLC_ENDPOINTS, mediaUrlOfVolc, pollVolcTask, statusOfVolc, taskIdOfVolc, textOfVolc, uploadVolcMedia, volcJson } from '../volc/engine.js'
import { json, object, output, tool, waitOf } from '../toolkit.js'
import { strOf } from '../toolkit.js'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'


const AUDIO_MODEL = 'seed-audio-1.0'
const ASR_MODEL = 'bigmodel'

async function submitMaas(
  ctx: Context,
  api: 'doubao.audio_generation' | 'doubao.asr',
  maasParams: Record<string, unknown>,
  waitMs: number,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const result = await volcJson(ctx, VOLC_ENDPOINTS.maasProxy, {
    json: { api, maas_params: maasParams },
    signal,
    timeoutMs: 180_000,
  })
  const taskId = taskIdOfVolc(result) ?? ''
  const response: Record<string, unknown> = {
    api,
    requestId: strOf(result.request_id),
    ...(taskId ? { taskId, status: statusOfVolc(result) || 'submitted' } : { response: result }),
  }
  const direct = mediaUrlOfVolc(result)
  if (direct !== undefined) response.mediaUrl = direct
  if (!taskId) return response
  if (waitMs <= 0) return response
  const polled = await pollVolcTask(ctx, taskId, signal, waitMs)
  const text = textOfVolc(polled.response)
  return {
    ...response,
    status: polled.status,
    ...(polled.mediaUrl === undefined ? {} : { mediaUrl: polled.mediaUrl }),
    ...(text === undefined ? {} : { text }),
    response: polled.response,
  }
}

export function maasTools(ctx: Context): ToolDefinition[] {
  return [
    tool({
      name: 'volc_maas_proxy',
      description: 'AI MediaKit 通用 MaaS 代理，POST /tools/call-maas-proxy：api 仅支持 doubao.audio_generation（豆包 TTS）与 doubao.asr（录音文件识别），maas_params 按对应模型官方字段透传。适合需要豆包官方原始参数、而命名工具不够用时；Seedance/Seedream 必须改用 ARK_API_KEY 的 volc_seedance_generate / volc_seedream_generate。',
      parameters: {
        api: { type: 'string', required: true, enum: ['doubao.audio_generation', 'doubao.asr'], description: '模型接口标识' },
        maasParams: { type: 'object', required: true, additionalProperties: true, description: '目标模型官方接口的业务参数' },
        waitMs: { type: 'number', description: '异步任务轮询等待毫秒，默认 0 只提交' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const api = strOf(args.api)
        if (api !== 'doubao.audio_generation' && api !== 'doubao.asr') {
          throw new Error('api 必须是 doubao.audio_generation 或 doubao.asr；Seedance/Seedream 请使用 volc_seedance_generate / volc_seedream_generate')
        }
        return json(await submitMaas(ctx, api, object(args.maasParams), waitOf(args.waitMs, 0), exec.signal))
      },
    }),
    tool({
      name: 'volc_doubao_audio_generate',
      description: '豆包语音合成 TTS（经 MediaKit MaaS 代理）：text 必填，可选 model（默认 seed-audio-1.0）和 options 里的音色等官方字段；返回 taskId/response，waitMs>0 时轮询并给出 mediaUrl/text。适合需要豆包原生音色的配音。',
      parameters: {
        text: { type: 'string', required: true, description: '要合成的文本' },
        model: { type: 'string', description: `音频模型标识，默认 ${AUDIO_MODEL}` },
        options: { type: 'object', additionalProperties: true, description: '豆包音频生成接口的其余字段，如音色' },
        waitMs: { type: 'number', description: '轮询等待毫秒，默认 0 只提交' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const text = strOf(args.text).trim()
        if (!text) throw new Error('请提供 text')
        const maas = { ...object(args.options), model: strOf(args.model) || AUDIO_MODEL, text_prompt: text }
        return json(await submitMaas(ctx, 'doubao.audio_generation', maas, waitOf(args.waitMs, 0), exec.signal))
      },
    }),
    tool({
      name: 'volc_doubao_asr',
      description: '豆包录音文件识别 ASR（经 MediaKit MaaS 代理）：audio 可传本机绝对路径或 URL，自动上传为 MediaKit 引用；可选 modelName（默认 bigmodel）和 options 里的官方识别字段。适合长音频、会议和字幕转写；waitMs>0 时返回 text。',
      parameters: {
        audio: { type: 'string', required: true, description: '本机音频绝对路径或 URL' },
        modelName: { type: 'string', description: `豆包 ASR 模型名，默认 ${ASR_MODEL}` },
        options: { type: 'object', additionalProperties: true, description: '豆包录音文件识别接口的其余字段' },
        waitMs: { type: 'number', description: '轮询等待毫秒，默认 0 只提交' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const raw = strOf(args.audio).trim()
        if (!raw) throw new Error('请提供 audio')
        const audio = (await uploadVolcMedia(ctx, raw, exec.signal)).mediaUrl
        const options = object(args.options)
        const request = { model_name: strOf(args.modelName) || ASR_MODEL, ...object(options.request) }
        const maas = { ...options, audio: { ...object(options.audio), url: audio }, request }
        return json(await submitMaas(ctx, 'doubao.asr', maas, waitOf(args.waitMs, 0), exec.signal))
      },
    }),
  ]
}
