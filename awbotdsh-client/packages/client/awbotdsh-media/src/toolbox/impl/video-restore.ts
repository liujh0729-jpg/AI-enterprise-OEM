import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { oneOf, uploads } from './shared.js'

/** 输出短边目标：从分辨率档位解析，夹在 480–2160 之间。 */
function targetShortSide(resolution: string): number {
  const match = /(\d{3,4})/u.exec(resolution)
  const value = match ? Number(match[1]) : 1080
  return Math.min(2160, Math.max(480, Number.isFinite(value) ? value : 1080))
}

async function runVideoRestore(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const videos = uploads(input.videos)
  if (videos.length === 0) throw new Error('请至少上传一个视频')
  const resolution = oneOf(input.resolution, ['720p', '1080p', '2k'] as const, '1080p')
  const mode = oneOf(input.mode, ['auto', 'ai', 'local'] as const, 'auto')
  const side = targetShortSide(resolution)
  const outputs = []
  for (const [index, video] of videos.entries()) {
    run.progress(index, videos.length, `修复第 ${index + 1}/${videos.length} 个视频`)
    const info = await run.probeStrict(video.relative)
    if (Math.min(info.width, info.height) >= side) {
      outputs.push({ source: video.relative, skipped: true, note: `视频已是 ${info.width}x${info.height}，短边不低于 ${side}` })
      continue
    }
    const target = await run.asset(`restore-${Date.now().toString(36)}-${index}.mp4`)
    const scale = `scale='if(gt(iw,ih),-2,${side})':'if(gt(iw,ih),${side},-2)':flags=lanczos`
    const filter = mode === 'local' ? `${scale},unsharp=5:5:0.6:5:5:0.0` : `${scale},unsharp=5:5:0.6:5:5:0.0,nlmeans=alls=6:allf=t+u`
    await run.ffmpeg([
      '-y', '-i', run.absolute(video.relative),
      '-vf', filter,
      '-c:v', 'libx264', '-preset', 'slow', '-crf', '17', '-pix_fmt', 'yuv420p',
      '-c:a', 'copy', '-movflags', '+faststart',
      target.path,
    ], `超清 ${index + 1}/${videos.length}`)
    const after = await run.probe(target.relative)
    outputs.push({ ...target, from: `${info.width}x${info.height}`, to: `${after.width}x${after.height}` })
  }
  run.progress(videos.length, videos.length, '完成')
  return { resolution, mode, videos: outputs, count: outputs.length }
}

/** Native video upscale: local ffmpeg lanczos + optional denoise, honoring the output tier. */
export const videoRestoreExecutor: ToolExecutor = {
  fields: [
    {
      key: 'videos',
      type: 'upload',
      accept: 'video',
      multiple: true,
      maxFiles: 10,
      label: { zh: '视频', en: 'Videos' },
      hint: { zh: '支持批量；短边低于目标分辨率才处理。', en: 'Batch supported; only clips below the target short side are processed.' },
    },
    {
      key: 'resolution',
      type: 'select',
      defaultValue: '1080p',
      label: { zh: '目标清晰度', en: 'Target resolution' },
      options: [
        { value: '720p', label: { zh: '720P', en: '720P' } },
        { value: '1080p', label: { zh: '1080P', en: '1080P' } },
        { value: '2k', label: { zh: '2K', en: '2K' } },
      ],
    },
    {
      key: 'mode',
      type: 'select',
      defaultValue: 'auto',
      label: { zh: '处理方式', en: 'Mode' },
      hint: { zh: '本地超清为重编码放大，不是 AI 超分；AI 模式在本地叠加降噪，成片增强可到媒体管线使用火山 MediaKit。', en: 'Local upscale is a re-encode, not AI super-resolution; AI mode adds local denoise, while the media pipeline can use Volc MediaKit.' },
      options: [
        { value: 'auto', label: { zh: '自动', en: 'Auto' } },
        { value: 'ai', label: { zh: 'AI 优先', en: 'AI first' } },
        { value: 'local', label: { zh: '仅本地', en: 'Local only' } },
      ],
    },
  ],
  run: runVideoRestore,
}
