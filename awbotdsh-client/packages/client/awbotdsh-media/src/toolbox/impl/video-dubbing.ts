import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { optionalMediaGateway } from '../../media/gateway.js'
import { flag, oneOf, text, uploads } from './shared.js'

/** 网关 JSON 字段可能是任意值；只把字符串与数字当作文本，其余一律视为空，避免 `[object Object]`。 */
function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

/**
 * Two-stage dubbing: extract the original lines for review first, then synthesize
 * the confirmed script with the uploaded reference audio and replace the source audio.
 */
async function runVideoDubbing(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const stage = oneOf(input.stage, ['extract', 'render'] as const, 'extract')
  const videos = uploads(input.video)
  const video = videos[0]
  if (video === undefined) throw new Error('请先上传要配音的视频')
  const language = text(input.language)

  if (stage === 'extract') {
    run.progress(1, 2, '识别原台词')
    const transcript = await run.transcribe({
      name: video.name,
      bytes: await run.read(video.relative),
      ...(text(input.asr_model) ? { model: text(input.asr_model) } : {}),
      ...(language ? { language } : {}),
      format: 'text',
    })
    if (!transcript.text) throw new Error('未能识别原始台词：ASR 未返回有效内容，请换一个 ASR 模型或确认视频有清晰人声')
    run.progress(2, 2, '台词提取完成')
    return {
      stage,
      text: transcript.text,
      video: video.name,
      model: text(input.asr_model),
      language,
      hint: '确认或修改这段台词后，把最终台词粘贴到「确认台词」，把阶段切到「按确认台词配音」，再上传参考音频开始配音。',
    }
  }

  const useOriginal = flag(input.use_original, false)
  let script = text(input.script)
  if (useOriginal) {
    run.progress(1, 4, '识别原视频台词')
    const transcript = await run.transcribe({
      name: video.name,
      bytes: await run.read(video.relative),
      ...(text(input.asr_model) ? { model: text(input.asr_model) } : {}),
      ...(language ? { language } : {}),
      format: 'text',
    })
    if (!transcript.text) throw new Error('未能识别原视频台词：请换一个 ASR 模型，或取消「直接沿用原台词」后手动填写台词')
    script = transcript.text
  }
  if (!script) throw new Error('请先提取台词，把确认或修改后的台词粘贴到「确认台词」后再开始配音；也可以勾选「直接沿用原台词」')
  const reference = uploads(input.reference)[0]
  if (reference === undefined) throw new Error('请上传一段参考音频：用于复刻声线')
  const model = text(input.model)
  run.progress(1, 4, '上传参考音频')
  const voice = await run.publicUrl(reference.relative)

  let source: { relative: string } = video
  if (flag(input.remove_subtitles, false)) {
    run.progress(2, 4, '擦除原视频字幕')
    source = await eraseSubtitles(run, video)
  }

  run.progress(3, 4, '合成配音并回填音轨')
  let speech: Awaited<ReturnType<typeof run.speech>>
  try {
    speech = await run.speech({
      text: script,
      ...(model ? { model } : {}),
      referenceAudioUrl: voice,
    })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`参考音频声线不可用：当前语音模型可能不支持参考音频复刻。请到「应用设置 → 创作」把语音模型换成支持参考音频的模型（如 IndexTTS），或配置平台声音克隆渠道后重试。${detail ? `（${detail}）` : ''}`)
  }
  const target = await run.asset(`dubbing-${Date.now()}.mp4`)
  await run.ffmpeg([
    '-y',
    '-i', run.absolute(source.relative),
    '-i', speech.path,
    '-map', '0:v:0',
    '-map', '1:a:0',
    '-c:v', 'copy',
    '-c:a', 'aac',
    '-shortest',
    target.path,
  ], '回填音轨')
  run.progress(4, 4, '完成')
  return {
    stage,
    text: script,
    video: target,
    speech,
    model,
    language,
    subtitles_removed: flag(input.remove_subtitles, false),
    voice_reference: voice,
  }
}

/** MediaKit subtitle erasure for the cleaned source before the new track is attached. */
async function eraseSubtitles(run: ToolRun, video: { relative: string }): Promise<{ relative: string }> {
  const media = optionalMediaGateway(run.ctx)
  if (media === undefined) {
    throw new Error('清除字幕需要 AIPDD 多模态插件与火山 MediaKit：请安装 AIPDD 插件，并到「设置 → 模型 → 第三方模型提供商」添加「火山引擎 AI MediaKit」填写 API Key；不需要清字幕时取消勾选即可')
  }
  const prepared = await media.volc.uploadVolcMedia(run.ctx, run.absolute(video.relative), run.signal)
  const submitted = await media.volc.volcJson(run.ctx, '/tools/erase-video-subtitle', {
    json: { video_url: prepared.mediaUrl },
    signal: run.signal,
    timeoutMs: 180_000,
  })
  const taskId = asText(submitted.task_id || '').trim()
  if (!taskId) {
    const direct = media.volc.mediaUrlOfVolc(submitted)
    if (direct !== undefined) return await run.download(direct, `dubbing-clean-${Date.now()}.mp4`)
    throw new Error('字幕清除没有返回任务：请确认火山 MediaKit Key 可用后重试，或取消勾选「清除字幕」')
  }
  const polled = await media.volc.pollVolcTask(run.ctx, taskId, run.signal, 30 * 60 * 1000)
  const url = polled.mediaUrl || polled.videoUrl
  if (url === undefined) throw new Error(`字幕清除任务 ${taskId} 未返回成片（状态 ${polled.status || '未知'}）`)
  return await run.download(url, `dubbing-clean-${Date.now()}.mp4`)
}

/** Native two-stage video dubbing: extract lines, confirm the script, then re-voice and replace the track. */
export const videoDubbingExecutor: ToolExecutor = {
  fields: [
    {
      key: 'stage',
      type: 'select',
      defaultValue: 'extract',
      label: { zh: '阶段', en: 'Stage' },
      hint: { zh: '先提取台词并确认，再按确认台词配音。', en: 'Extract and confirm the lines first, then dub the confirmed script.' },
      options: [
        { value: 'extract', label: { zh: '1. 提取原台词', en: '1. Extract original lines' } },
        { value: 'render', label: { zh: '2. 按确认台词配音', en: '2. Dub the confirmed script' } },
      ],
    },
    {
      key: 'video',
      type: 'upload',
      accept: 'video',
      multiple: false,
      label: { zh: '源视频', en: 'Source video' },
      hint: { zh: '两个阶段都使用同一条源视频。', en: 'Both stages use the same source video.' },
    },
    { key: 'language', type: 'text', label: { zh: '语种提示', en: 'Language hint' }, placeholder: { zh: '如 zh、en；原台词不翻译', en: 'e.g. zh, en; lines are not translated' } },
    { key: 'asr_model', type: 'model', modelKind: 'asr', label: { zh: 'ASR 模型', en: 'ASR model' }, hint: { zh: '提取台词或直接沿用原台词时使用；打开功能时默认选中已配置的 ASR 模型。', en: 'Used for extraction or reusing original lines; the configured ASR model is preselected.' } },
    {
      key: 'script',
      type: 'textarea',
      when: { key: 'stage', equals: 'render' },
      label: { zh: '确认台词', en: 'Confirmed script' },
      hint: { zh: '把上一步提取的台词粘贴到这里，可先修改；也可以勾选下方「直接沿用原台词」。', en: 'Paste the extracted lines here, edit them, or use the original lines below.' },
    },
    { key: 'use_original', type: 'switch', when: { key: 'stage', equals: 'render' }, label: { zh: '直接沿用原台词', en: 'Reuse original lines' }, hint: { zh: '跳过手动填写，重新识别原视频台词后直接替换音轨。', en: 'Skip manual input and replace the track with the original lines.' }, defaultValue: false },
    { key: 'reference', type: 'upload', accept: 'audio', multiple: false, when: { key: 'stage', equals: 'render' }, label: { zh: '参考音频', en: 'Reference audio' }, hint: { zh: '用这段人声复刻声线；需要选择支持参考音频的语音模型（如 IndexTTS）。', en: 'Voice sample for cloning; choose a model that supports reference audio (e.g. IndexTTS).' } },
    { key: 'model', type: 'model', modelKind: 'audio', when: { key: 'stage', equals: 'render' }, label: { zh: '语音模型', en: 'Speech model' }, hint: { zh: '选择支持参考音频/声音复刻的模型（如 IndexTTS）；打开功能时预选已配置模型。', en: 'Choose a model that supports reference audio or voice cloning (e.g. IndexTTS); the configured model is preselected.' } },
    { key: 'remove_subtitles', type: 'switch', when: { key: 'stage', equals: 'render' }, label: { zh: '清除原视频字幕', en: 'Erase original subtitles' }, hint: { zh: '调用火山 MediaKit 字幕擦除后再回填新音轨。', en: 'Erases subtitles with MediaKit before attaching the new track.' }, defaultValue: false },
  ],
  run: runVideoDubbing,
}
