import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { parseJsonReply } from '../../llm.js'
import { count, text, uploads } from './shared.js'

/** 视觉模型 JSON 字段可能是任意值；只把字符串与数字当作文本，其余一律视为空，避免 `[object Object]`。 */
function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

interface CloneShot {
  index: number
  frameIndex: number
  duration: number
  visual: string
  prompt: string
}

interface ClonePlan {
  title: string
  shots: CloneShot[]
}

function parsePlan(raw: string): ClonePlan {
  const parsed = parseJsonReply(raw)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('视觉模型没有返回分镜 JSON')
  const record = parsed as Record<string, unknown>
  const rows = Array.isArray(record.shots) ? record.shots : []
  const shots = rows.flatMap((row, index) => {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) return []
    const item = row as Record<string, unknown>
    const frameIndex = Number(item.frame_index ?? item.frameIndex ?? index + 1)
    const duration = Number(item.duration ?? item.seconds ?? 3)
    const prompt = asText(item.prompt ?? item.video_prompt ?? item.videoPrompt ?? '')
    const visual = asText(item.visual ?? item.description ?? '')
    if (!prompt.trim()) return []
    return [{
      index: index + 1,
      frameIndex: Number.isFinite(frameIndex) && frameIndex > 0 ? Math.round(frameIndex) : index + 1,
      duration: Number.isFinite(duration) && duration > 0 ? Math.min(10, Math.max(1, duration)) : 3,
      visual,
      prompt: prompt.trim(),
    }]
  })
  if (shots.length === 0) throw new Error('视觉模型没有给出可执行的镜头')
  return { title: asText(record.title || ''), shots }
}

async function concatVideos(run: ToolRun, files: string[], outName: string): Promise<{ relative: string; url: string; path: string }> {
  const list = await run.save(`concat-${Date.now()}.txt`, Buffer.from(files.map(path => `file '${path.split('\\').join('/').replace(/'/g, "'\\''")}'`).join('\n') + '\n', 'utf8'))
  const target = await run.asset(outName)
  await run.ffmpeg([
    '-y',
    '-f', 'concat',
    '-safe', '0',
    '-i', list.path,
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    target.path,
  ], '拼接成片')
  return target
}

async function runVideoClone(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const videos = uploads(input.videos)
  if (videos.length === 0) throw new Error('请先上传参考视频')
  const videoModel = text(input.model)
  const visionModel = text(input.vision_model)
  const prompt = text(input.prompt)
  const ratio = text(input.aspect) || '9:16'
  const maxFrames = count(input.max_frames, 16, 4, 40)
  const referenceImages = uploads(input.references)
  const edits = []
  for (const [videoIndex, video] of videos.entries()) {
    run.progress(videoIndex, videos.length, `分析第 ${videoIndex + 1}/${videos.length} 条参考视频`)
    const frames = await run.frames(video.relative, maxFrames)
    if (frames.length === 0) throw new Error(`未能抽取关键帧：${video.name}`)
    const images = []
    for (const frame of frames) images.push({ name: frame.relative.split('/').pop() || 'frame.jpg', bytes: await run.read(frame.relative) })
    for (const reference of referenceImages) images.push({ name: reference.name, bytes: await run.read(reference.relative) })
    const raw = await run.vision({
      system: '你是影视分镜师。只根据给出的关键帧输出 JSON，不要输出任何解释。',
      prompt: [
        `下面按时间顺序给你 ${frames.length} 张参考视频关键帧，请把它拆成 3-8 个镜头并逐镜写复刻提示词。`,
        '输出严格 JSON：{"title":"标题","shots":[{"index":1,"frame_index":1,"duration":3,"visual":"这一镜画面描述","prompt":"高质量视频生成提示词，写清主体、动作、运镜、环境、光影、风格、画幅"}]}',
        `frame_index 必须是 1 到 ${frames.length} 的整数，代表这一镜最有代表性的关键帧。`,
        prompt ? `用户额外要求：${prompt}` : '',
      ].filter(Boolean).join('\n'),
      images,
      ...(visionModel ? { model: visionModel } : {}),
    })
    const plan = parsePlan(raw)
    const clips: string[] = []
    for (const [shotIndex, shot] of plan.shots.entries()) {
      run.progress(videoIndex, videos.length, `复刻第 ${videoIndex + 1}/${videos.length} 条 · 镜头 ${shotIndex + 1}/${plan.shots.length}`)
      const frame = frames[Math.min(frames.length - 1, Math.max(0, shot.frameIndex - 1))]
      if (frame === undefined) continue
      const clip = await run.video({
        prompt: shot.prompt,
        duration: shot.duration,
        ratio,
        ...(videoModel ? { model: videoModel } : {}),
        image: { name: frame.relative.split('/').pop() || 'frame.jpg', bytes: await run.read(frame.relative) },
      })
      clips.push(clip.path)
    }
    if (clips.length === 0) throw new Error('没有生成任何镜头')
    const final = await concatVideos(run, clips, `clone-${Date.now().toString(36)}-${videoIndex}.mp4`)
    edits.push({ source: video.name, title: plan.title, shots: plan.shots.length, final })
  }
  run.progress(videos.length, videos.length, '完成')
  return { edits, count: edits.length }
}

/** Native video clone: extract frames, plan shots with a vision model, regenerate each shot and join them. */
export const videoCloneExecutor: ToolExecutor = {
  fields: [
    {
      key: 'videos',
      type: 'upload',
      accept: 'video',
      multiple: true,
      maxFiles: 10,
      label: { zh: '参考视频', en: 'Reference videos' },
      hint: { zh: '支持批量；每条参考视频单独复刻。', en: 'Batch supported; each reference video is recreated separately.' },
    },
    {
      key: 'references',
      type: 'upload',
      accept: 'image',
      multiple: true,
      maxFiles: 4,
      label: { zh: '参考图（可选）', en: 'Reference images (optional)' },
      hint: { zh: '给视觉模型补充人物/产品外观参考。', en: 'Extra identity or product references for the vision model.' },
    },
    { key: 'vision_model', type: 'model', modelKind: 'vision', label: { zh: '视觉模型', en: 'Vision model' }, hint: modelFieldHint({ zh: '用于拆解镜头', en: 'Plans the shots' }) },
    { key: 'model', type: 'model', modelKind: 'video', label: { zh: '视频模型', en: 'Video model' }, hint: modelFieldHint({ zh: '逐镜生成视频', en: 'Generates each shot' }) },
    { key: 'aspect', type: 'select', defaultValue: '9:16', label: { zh: '画幅', en: 'Aspect ratio' }, options: ['9:16', '16:9', '1:1', '4:3', '3:4'].map(value => ({ value, label: { zh: value, en: value } })) },
    { key: 'max_frames', type: 'number', defaultValue: 16, min: 4, max: 40, label: { zh: '最多关键帧', en: 'Max key frames' } },
    { key: 'prompt', type: 'textarea', label: { zh: '补充要求', en: 'Extra instructions' }, placeholder: { zh: '可选：如「保持原片节奏」「人物不变」', en: 'Optional: keep the pacing, keep the person' } },
  ],
  run: runVideoClone,
}
