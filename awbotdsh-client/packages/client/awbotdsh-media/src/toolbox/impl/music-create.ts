import type { ToolExecutor, ToolField } from '../fields.js'
import type { ToolRun } from '../run.js'
import { oneOf, text, uploads } from './shared.js'

const MODE_FIELD: ToolField = {
  key: 'mode',
  type: 'select',
  defaultValue: 'one_sentence',
  label: { zh: '创作方式', en: 'Creation mode' },
  options: [
    { value: 'one_sentence', label: { zh: '一句话生成', en: 'One sentence' } },
    { value: 'lyrics', label: { zh: '按歌词生成', en: 'From lyrics' } },
    { value: 'instrumental', label: { zh: '纯音乐', en: 'Instrumental' } },
    { value: 'cover', label: { zh: '翻唱', en: 'Cover' } },
    { value: 'humming', label: { zh: '哼唱成歌', en: 'Humming to song' } },
  ],
}

const MODEL_FIELD: ToolField = {
  key: 'model',
  type: 'model',
  modelKind: 'music',
  label: { zh: '音乐模型', en: 'Music model' },
  hint: { zh: '需要在「设置 → 模型与渠道」里配置支持音乐生成的渠道；翻唱请选名称含 cover 的模型。', en: 'Configure a music-capable channel under Settings → Models; pick a cover model for covers.' },
}

async function runMusicCreate(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const mode = oneOf(input.mode, ['one_sentence', 'lyrics', 'instrumental', 'cover', 'humming'] as const, 'one_sentence')
  // 显式选择可选；留空由 run.music → pickModel 按「创作默认 → 全局默认」解析，缺失时统一报错。
  const model = text(input.model)
  const prompt = text(input.prompt)
  const lyrics = text(input.lyrics)
  const source = oneOf(input.source, ['newapi', 'plaza'] as const, 'newapi')
  const format = oneOf(input.format, ['mp3', 'wav'] as const, 'mp3')
  const files = uploads(input.reference)
  const reference = files[0]
  run.progress(0, 2, '提交音乐生成')
  const audio = await run.music({
    mode,
    model,
    source,
    format,
    ...(prompt ? { prompt } : {}),
    ...(lyrics ? { lyrics } : {}),
    ...(reference === undefined ? {} : { reference: { name: reference.name, bytes: await run.read(reference.relative) } }),
  })
  run.progress(2, 2, '完成')
  return { mode, model, source, audio }
}

/** Native music creation over the DSH compute gateway. */
export const musicCreateExecutor: ToolExecutor = {
  fields: [
    MODE_FIELD,
    {
      key: 'prompt',
      type: 'textarea',
      label: { zh: '描述 / 风格', en: 'Description / style' },
      when: { key: 'mode', in: ['one_sentence', 'instrumental', 'cover'] },
      placeholder: { zh: '如：温暖的民谣，木吉他，慢速，适合黄昏', en: 'e.g. warm folk, acoustic guitar, slow, dusk' },
    },
    {
      key: 'lyrics',
      type: 'textarea',
      label: { zh: '歌词', en: 'Lyrics' },
      when: { key: 'mode', in: ['lyrics', 'cover', 'humming'] },
      hint: { zh: '支持 [Verse] / [Chorus] 结构标签；哼唱模式留空则使用上游识别出的歌词。', en: 'Section tags like [Verse] / [Chorus] are supported; humming can leave it empty to use the detected lyrics.' },
    },
    {
      key: 'reference',
      type: 'upload',
      accept: 'audio',
      when: { key: 'mode', in: ['cover', 'humming'] },
      label: { zh: '参考音频', en: 'Reference audio' },
      hint: { zh: '翻唱：6 秒–6 分钟、≤50MB；哼唱：上传哼唱录音。', en: 'Cover: 6 seconds–6 minutes, up to 50MB; humming: the hummed recording.' },
    },
    MODEL_FIELD,
    {
      key: 'source',
      type: 'select',
      defaultValue: 'newapi',
      label: { zh: '算力来源', en: 'Compute source' },
      options: [
        { value: 'newapi', label: { zh: 'NewAPI 渠道', en: 'NewAPI channel' } },
        { value: 'plaza', label: { zh: '本系统算力广场', en: 'Platform compute plaza' } },
      ],
    },
    {
      key: 'format',
      type: 'select',
      defaultValue: 'mp3',
      label: { zh: '格式', en: 'Format' },
      options: [
        { value: 'mp3', label: { zh: 'MP3', en: 'MP3' } },
        { value: 'wav', label: { zh: 'WAV', en: 'WAV' } },
      ],
    },
  ],
  run: runMusicCreate,
}
