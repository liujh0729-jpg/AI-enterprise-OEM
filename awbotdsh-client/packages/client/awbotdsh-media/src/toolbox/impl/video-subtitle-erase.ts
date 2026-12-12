import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { uploads } from './shared.js'
import { parseBox, pixelBox } from './video-erase.js'

async function runVideoSubtitleErase(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const videos = uploads(input.videos)
  if (videos.length === 0) throw new Error('请至少上传一个视频')
  const box = parseBox(input.box)
  if (box === null) throw new Error('请填写字幕区域：x,y,width,height（0–1 归一化）')
  const outputs = []
  for (const [index, video] of videos.entries()) {
    run.progress(index, videos.length, `去除第 ${index + 1}/${videos.length} 个视频的字幕`)
    const info = await run.probeStrict(video.relative)
    const region = pixelBox(box, info.width, info.height)
    const target = await run.asset(`no-subtitle-${Date.now().toString(36)}-${index}.mp4`)
    await run.ffmpeg([
      '-y', '-i', run.absolute(video.relative),
      '-vf', `delogo=x=${region.x}:y=${region.y}:w=${region.w}:h=${region.h}:show=0`,
      '-c:a', 'copy',
      target.path,
    ], `去字幕 ${index + 1}/${videos.length}`)
    outputs.push(target)
  }
  run.progress(videos.length, videos.length, '完成')
  return { box, videos: outputs, count: outputs.length }
}

/** Native subtitle removal: ffmpeg delogo over the subtitle region, audio copied. */
export const videoSubtitleEraseExecutor: ToolExecutor = {
  fields: [
    {
      key: 'videos',
      type: 'upload',
      accept: 'video',
      multiple: true,
      maxFiles: 20,
      label: { zh: '视频', en: 'Videos' },
      hint: { zh: '支持批量；每个视频套用同一个字幕区域。', en: 'Batch supported; the same subtitle region applies to every video.' },
    },
    {
      key: 'box',
      type: 'box',
      label: { zh: '字幕区域', en: 'Subtitle region' },
      hint: { zh: '归一化 x,y,width,height（0–1），例如 0.05,0.8,0.9,0.15 表示底部字幕条。', en: 'Normalized x,y,width,height in 0–1, e.g. 0.05,0.8,0.9,0.15 for a bottom subtitle band.' },
    },
  ],
  run: runVideoSubtitleErase,
}
