import { modelFieldHint } from '../fields.js'
import type { ToolExecutor, ToolField } from '../fields.js'
import type { ToolRun } from '../run.js'
import { text, uploads } from './shared.js'
import type { UploadedInput } from './shared.js'

type OmniKind = 'lip-sync' | 'replace-person' | 'replace-product'

function isVideo(name: string): boolean {
  return /\.(mp4|mov|webm|mkv|avi)(\?|$)/i.test(name)
}

async function firstFrameBytes(run: ToolRun, file: UploadedInput): Promise<{ name: string; bytes: Buffer }> {
  if (!isVideo(file.name)) {
    return { name: file.name, bytes: await run.read(file.relative) }
  }
  const frames = await run.frames(file.relative, 1)
  const frame = frames[0]
  if (frame === undefined) throw new Error(`无法从视频抽取首帧：${file.name}`)
  return { name: frame.relative.split('/').pop() || 'frame.jpg', bytes: await run.read(frame.relative) }
}

async function runLipSync(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const bases = uploads(input.bases)
  if (bases.length === 0) throw new Error('请至少上传一张底图或一段视频')
  const audio = uploads(input.audio)[0]
  if (audio === undefined) throw new Error('请上传驱动音频')
  const model = text(input.model)
  const prompt = text(input.prompt) || '对口型：让人物按照音频自然说话，口型与音频同步，保持原有画面与镜头。'
  const audioUrl = await run.publicUrl(audio.relative)
  const outputs = []
  for (const [index, base] of bases.entries()) {
    run.progress(index, bases.length, `生成第 ${index + 1}/${bases.length} 条`)
    const image = await firstFrameBytes(run, base)
    outputs.push(await run.video({
      prompt,
      audioUrl,
      image,
      ...(model ? { model } : {}),
    }))
  }
  run.progress(bases.length, bases.length, '完成')
  return { prompt, videos: outputs, count: outputs.length }
}

async function runReplace(kind: OmniKind, input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const videos = uploads(input.videos)
  if (videos.length === 0) throw new Error('请至少上传一段视频')
  const reference = uploads(input.reference)[0]
  if (reference === undefined) throw new Error(kind === 'replace-person' ? '请上传人物参考图' : '请上传产品参考图')
  const model = text(input.model)
  const what = kind === 'replace-person' ? '人物' : '产品'
  const prompt = text(input.prompt) || `保持原视频的镜头、动作与节奏，把视频里的${what}替换成参考图里的${what}，外观、材质与光影自然融合。`
  const referenceUrl = await run.publicUrl(reference.relative)
  const outputs = []
  for (const [index, video] of videos.entries()) {
    run.progress(index, videos.length, `替换第 ${index + 1}/${videos.length} 条`)
    const sourceUrl = await run.publicUrl(video.relative)
    const image = { name: reference.name, bytes: await run.read(reference.relative) }
    outputs.push(await run.video({
      prompt,
      image,
      referenceUrls: [sourceUrl, referenceUrl],
      ...(model ? { model } : {}),
    }))
  }
  run.progress(videos.length, videos.length, '完成')
  return { prompt, videos: outputs, count: outputs.length }
}

const MODEL_FIELD: ToolField = { key: 'model', type: 'model', modelKind: 'video', label: { zh: '视频模型', en: 'Video model' }, hint: modelFieldHint({ zh: '建议选择支持参考生成的视频模型', en: 'Prefer a reference-capable video model' }) }

const PROMPT_FIELD: ToolField = { key: 'prompt', type: 'textarea', label: { zh: '补充要求', en: 'Extra instructions' }, placeholder: { zh: '可选：描述替换后的外观、动作或镜头要求', en: 'Optional: describe the target look, motion or camera' } }

/** Native lip-sync: drive a base image/video with an uploaded audio track. */
export const lipSyncExecutor: ToolExecutor = {
  fields: [
    { key: 'bases', type: 'upload', accept: 'video-or-image', multiple: true, maxFiles: 20, label: { zh: '底图 / 视频', en: 'Bases' }, hint: { zh: '支持批量；视频会取首帧作为底图。', en: 'Batch supported; videos use their first frame.' } },
    { key: 'audio', type: 'upload', accept: 'audio', multiple: false, label: { zh: '参考音频', en: 'Reference audio' }, hint: { zh: '上传一段参考音频，系统会自动放进平台数字资产并交给模型。', en: 'Upload reference audio; it is placed in platform digital assets and passed to the model.' } },
    PROMPT_FIELD,
    MODEL_FIELD,
  ],
  run: runLipSync,
}

export const replacePersonExecutor: ToolExecutor = {
  fields: [
    { key: 'videos', type: 'upload', accept: 'video', multiple: true, maxFiles: 20, label: { zh: '原视频', en: 'Source videos' } },
    { key: 'reference', type: 'upload', accept: 'image', multiple: false, label: { zh: '人物参考图', en: 'Person reference' } },
    PROMPT_FIELD,
    MODEL_FIELD,
  ],
  run: (input, run) => runReplace('replace-person', input, run),
}

export const replaceProductExecutor: ToolExecutor = {
  fields: [
    { key: 'videos', type: 'upload', accept: 'video', multiple: true, maxFiles: 20, label: { zh: '原视频', en: 'Source videos' } },
    { key: 'reference', type: 'upload', accept: 'image', multiple: false, label: { zh: '产品参考图', en: 'Product reference' } },
    PROMPT_FIELD,
    MODEL_FIELD,
  ],
  run: (input, run) => runReplace('replace-product', input, run),
}
