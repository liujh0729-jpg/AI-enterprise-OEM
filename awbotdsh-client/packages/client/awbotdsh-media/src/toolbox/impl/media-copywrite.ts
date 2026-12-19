import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { flag, oneOf, text, uploads } from './shared.js'

function rewritePrompt(original: string, tone: string, product: string, extra: string): string {
  return [
    '你是短视频文案改写专家。把下面这段提取文案改写成「用户自己的原创口播文案」，用于二次发布。',
    '要求：',
    '- 保留原意和事实信息，但重写句子结构、开头、转折和结尾，换用同义表达，避免与原文逐句相同。',
    '- 不要照抄原文连续超过 12 个字，不要保留原作者的口头禅或平台水印信息。',
    '- 只能改写，不要编造原文没有的产品功效、数据或承诺。',
    tone ? `- 语气：${tone}` : '',
    product ? `- 产品/服务：${product}（自然融入，不要硬广堆砌）` : '',
    extra ? `- 额外要求：${extra}` : '',
    '只输出改写后的纯文案，不要标题、不要解释、不要 Markdown。',
    '',
    '原提取文案：',
    original,
  ].filter(Boolean).join('\n')
}

async function runMediaCopywrite(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const source = oneOf(input.source, ['link', 'upload_video', 'upload_audio'] as const, 'upload_video')
  const model = text(input.model)
  const language = text(input.language)
  let name = ''
  let bytes: Buffer
  if (source === 'link') {
    const url = text(input.url)
    if (!url) throw new Error('请粘贴视频分享链接')
    // url 最终是 yt-dlp 的 argv：以 `-` 开头会被当成选项（如 --exec），先限定协议。
    if (!/^https?:\/\//i.test(url)) throw new Error('视频链接必须以 http:// 或 https:// 开头')
    run.progress(1, 3, '下载媒体')
    const downloaded = await run.fetchMedia(url, 'source.mp4')
    name = downloaded.relative.split('/').pop() || 'source.mp4'
    bytes = await run.read(downloaded.relative)
  } else {
    const files = uploads(input[source === 'upload_video' ? 'video' : 'audio'])
    const first = files[0]
    if (first === undefined) throw new Error(source === 'upload_video' ? '请先上传视频' : '请先上传音频')
    name = first.name
    bytes = await run.read(first.relative)
  }
  run.progress(2, 3, 'ASR 转写')
  const transcript = await run.transcribe({
    name,
    bytes,
    ...(model ? { model } : {}),
    ...(language ? { language } : {}),
    format: 'text',
  })
  if (!transcript.text) throw new Error('ASR 没有返回有效文案')
  const rewrite = flag(input.rewrite, false)
  let output = transcript.text
  if (rewrite) {
    run.progress(3, 4, '改写成自己的文案')
    const rewritten = await run.text({
      system: '你是短视频口播文案改写专家。只输出改写后的正文。',
      user: rewritePrompt(transcript.text, text(input.tone), text(input.product), text(input.rewrite_prompt)),
      ...(text(input.rewrite_model) ? { model: text(input.rewrite_model) } : {}),
    })
    if (!rewritten.trim()) throw new Error('文案改写没有返回内容：请检查文本模型配置后重试')
    output = rewritten.trim()
  }
  run.progress(rewrite ? 4 : 3, rewrite ? 4 : 3, '保存文案')
  const txt = await run.save(`copywrite-${Date.now()}.txt`, Buffer.from(output, 'utf8'))
  return {
    text: output,
    original_text: transcript.text,
    rewritten: rewrite,
    source,
    model,
    txt_relative: txt.relative,
    txt_url: txt.url,
    chars: output.length,
  }
}

/** Native media script extraction: download or accept a media file, transcribe it, save a txt. */
export const mediaCopywriteExecutor: ToolExecutor = {
  fields: [
    {
      key: 'source',
      type: 'select',
      defaultValue: 'upload_video',
      label: { zh: '来源', en: 'Source' },
      options: [
        { value: 'upload_video', label: { zh: '上传视频', en: 'Upload video' } },
        { value: 'upload_audio', label: { zh: '上传音频', en: 'Upload audio' } },
        { value: 'link', label: { zh: '粘贴链接', en: 'Paste a link' } },
      ],
    },
    {
      key: 'url',
      type: 'text',
      when: { key: 'source', equals: 'link' },
      label: { zh: '视频链接', en: 'Video link' },
      placeholder: { zh: '粘贴视频分享链接或整段分享文案', en: 'Paste a video share link or the full share text' },
      hint: { zh: '使用本机 yt-dlp 下载；需要先在 设置 → 环境检测 安装 yt-dlp。', en: 'Downloads with local yt-dlp; install it under Settings → Environment first.' },
    },
    {
      key: 'video',
      type: 'upload',
      accept: 'video',
      when: { key: 'source', equals: 'upload_video' },
      label: { zh: '视频', en: 'Video' },
      hint: { zh: '上限 100MB；直接交给 ASR 转写。', en: 'Up to 100MB; sent directly to ASR.' },
    },
    {
      key: 'audio',
      type: 'upload',
      accept: 'audio',
      when: { key: 'source', equals: 'upload_audio' },
      label: { zh: '音频', en: 'Audio' },
      hint: { zh: '上限 100MB；直接交给 ASR 转写。', en: 'Up to 100MB; sent directly to ASR.' },
    },
    { key: 'language', type: 'text', label: { zh: '语言提示', en: 'Language hint' }, placeholder: { zh: '如 zh、en；留空自动判断', en: 'e.g. zh, en; empty auto-detects' } },
    { key: 'model', type: 'model', modelKind: 'asr', label: { zh: 'ASR 模型', en: 'ASR model' }, hint: { zh: '打开功能时默认选中已配置的 ASR 模型。', en: 'The configured ASR model is preselected when the tool opens.' } },
    {
      key: 'rewrite',
      type: 'switch',
      label: { zh: '改写成自己的文案', en: 'Rewrite into my own copy' },
      hint: { zh: '开启后用文本模型重写，降低与他人内容重复判定。', en: 'Rewrite with a text model to reduce duplicate-content matching.' },
      defaultValue: false,
    },
    {
      key: 'tone',
      type: 'select',
      when: { key: 'rewrite', equals: true },
      label: { zh: '语气', en: 'Tone' },
      defaultValue: '自然口语',
      options: [
        { value: '自然口语', label: { zh: '自然口语', en: 'Natural spoken' } },
        { value: '专业可信', label: { zh: '专业可信', en: 'Professional' } },
        { value: '轻松幽默', label: { zh: '轻松幽默', en: 'Humorous' } },
        { value: '真诚种草', label: { zh: '真诚种草', en: 'Sincere recommendation' } },
        { value: '强转化', label: { zh: '强转化', en: 'Conversion-driven' } },
      ],
    },
    {
      key: 'product',
      type: 'text',
      when: { key: 'rewrite', equals: true },
      label: { zh: '产品 / 服务', en: 'Product / service' },
      placeholder: { zh: '要自然融入的产品或服务名称', en: 'Product or service to weave in naturally' },
    },
    {
      key: 'rewrite_prompt',
      type: 'textarea',
      when: { key: 'rewrite', equals: true },
      label: { zh: '额外改写提示词', en: 'Extra rewrite prompt' },
      placeholder: { zh: '如：保留价格信息；开头换成提问；面向宝妈人群', en: 'e.g. keep the price; open with a question; target new parents' },
    },
    {
      key: 'rewrite_model',
      type: 'model',
      modelKind: 'text',
      when: { key: 'rewrite', equals: true },
      label: { zh: '改写文本模型', en: 'Rewrite model' },
      hint: { zh: '打开功能时默认选中已配置的文本模型。', en: 'The configured text model is preselected when the tool opens.' },
    },
  ],
  run: runMediaCopywrite,
}
