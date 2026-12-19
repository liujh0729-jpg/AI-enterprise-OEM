import type { ToolExecutor } from '../fields.js'
import { modelFieldHint } from '../fields.js'
import type { ToolRun } from '../run.js'
import { classifyShot, classificationHint, VISUAL_CLASS_LABELS } from '../../reverse/visual-class.js'
import { text } from './shared.js'

function buildPrompt(frameCount: number, durationSec: number, extra: string): string {
  const durationHint = durationSec > 0
    ? `该视频总时长约 ${durationSec.toFixed(2)} 秒，所有镜头时长加起来应接近这个值。`
    : '视频总时长未知，请按关键帧的疏密给出合理时长。'
  const lines = [
    `下面按时间顺序给你 ${frameCount} 张从参考视频里抽取的关键帧，请把这段视频拆解成一整张分镜剧本表。`,
    '这是视频拆解任务，不是原创任务：内容必须如实描述关键帧里真实出现的主体、场景、动作和风格，严禁套用示例角色或示例场景。',
    '先通读全部关键帧判断这究竟是什么内容（人物？动物？动画？实拍？），再决定角色名和角色描述。主体不是人时，就照实写成该动物 / 物体 / 形象，不要替换成人物。',
    durationHint,
    '把连续的关键帧归纳成若干叙事镜头，不要逐帧机械罗列。',
    '',
    '输出要求（严格遵守，不要输出散文摘要）：',
    '- 每个镜头以这行开头：【镜头 N】时长 X 秒｜景别：近景/中景/特写等',
    '- 随后逐行输出：画面：…、角色1：…、角色2：…、动作：…、情绪：…、场景标签：…、光影氛围：…、音效：…、对白：…（没有对白写“无”）、分镜提示词：…、视频运动提示词：…',
    '- 镜号连续递增；时长大多 2-5 秒；同一个人物在所有镜头里使用完全一致的角色名。',
    '- 分镜提示词要像高质量图像生成提示词；视频运动提示词要像高质量视频运动提示词，主体动作必须是可见物理动作。',
  ]
  if (extra) lines.push('', `用户额外要求：\n${extra}`)
  return lines.join('\n')
}

async function runVideoReverseScript(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const video: unknown = Array.isArray(input.video) ? input.video[0] : input.video
  const files: unknown[] = Array.isArray(video) ? video : video !== null && typeof video === 'object' ? [video] : []
  const source = files[0]
  if (source === null || typeof source !== 'object' || typeof (source as Record<string, unknown>).relative !== 'string') {
    throw new Error('请先上传要反推的视频')
  }
  const relative = String((source as Record<string, unknown>).relative)
  const name = typeof (source as Record<string, unknown>).name === 'string' ? String((source as Record<string, unknown>).name) : 'video.mp4'
  const model = text(input.model)
  const extra = text(input.prompt)
  run.progress(1, 4, '抽取关键帧')
  const info = await run.probe(relative)
  const frames = await run.frames(relative, 20)
  if (frames.length === 0) throw new Error('未能从视频抽取到关键帧，请确认视频可被 ffmpeg 读取')
  // 先测后推：用实测的画面比例做初步判定，结论作为参考交给视觉模型看图核对。
  run.progress(2, 4, '测量画面信号')
  const ratio = info.height > 0 ? info.width / info.height : 0
  const signals = {
    // 超宽幅（约 2.39:1 上下）常是影视素材；竖屏不一定，只作弱信号，交由图确认。
    ...(ratio > 0 && ratio >= 2.0 ? { seen: ['film'] } : {}),
  }
  const verdict = classifyShot(signals)
  run.progress(3, 4, `视觉模型反推剧本（${frames.length} 帧）`)
  const images = []
  for (const frame of frames) images.push({ name: frame.relative.split('/').pop() || 'frame.jpg', bytes: await run.read(frame.relative) })
  const script = await run.vision({
    prompt: [buildPrompt(frames.length, info.durationSec, extra), '', classificationHint(signals)].join('\n'),
    images,
    system: '你是影视分镜师。只根据给出的关键帧写分镜剧本，不编造画面里没有的内容。',
    ...(model ? { model } : {}),
  })
  run.progress(4, 4, '保存剧本')
  const txt = await run.save(`script-reverse-${Date.now()}.txt`, Buffer.from(script, 'utf8'))
  return {
    title: name,
    script,
    frame_count: frames.length,
    duration_sec: info.durationSec,
    model,
    visual_class: VISUAL_CLASS_LABELS[verdict.visualClass],
    visual_class_confidence: verdict.confidence,
    txt_relative: txt.relative,
    txt_url: txt.url,
  }
}

/** Native video-to-script: extract key frames with ffmpeg and ask a vision model for a shot list. */
export const videoReverseScriptExecutor: ToolExecutor = {
  fields: [
    {
      key: 'video',
      type: 'upload',
      accept: 'video',
      multiple: false,
      label: { zh: '视频', en: 'Video' },
      hint: { zh: '支持常见视频格式；会先用 ffmpeg 抽取关键帧。', en: 'Common video formats are supported; key frames are extracted with ffmpeg first.' },
    },
    { key: 'model', type: 'model', modelKind: 'vision', label: { zh: '视觉模型', en: 'Vision model' }, hint: modelFieldHint() },
    {
      key: 'prompt',
      type: 'textarea',
      label: { zh: '补充要求', en: 'Extra instructions' },
      placeholder: { zh: '可选：如「突出人物对白」「按影视节奏拆分」', en: 'Optional: e.g. emphasize dialogue, cut like a short drama' },
    },
  ],
  run: runVideoReverseScript,
}
