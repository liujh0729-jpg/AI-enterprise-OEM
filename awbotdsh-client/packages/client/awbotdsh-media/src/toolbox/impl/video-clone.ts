import { mkdir } from 'node:fs/promises'
import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolFile, ToolRun } from '../run.js'
import { count, flag, text, uploads } from './shared.js'
import { checkCaptions } from '../../studio/captions/qc.ts'
import { resegmentCaptions } from '../../studio/captions/resegment.ts'
import { DEFAULT_LOUDNESS, duckingEnvelope, loudnormFilter } from '../../studio/audio/mix.ts'
import { canvasOf, evenBounds, fitLine, parseSceneTimes, parseShotJson, shotsFromCuts } from '../../studio/remake/pipeline.ts'

/**
 * 响度归一：单遍 loudnorm（动态模式）。
 *
 * 两遍法需要第一遍把测量 JSON 写到 stderr，但 `run.ffmpeg` 不返回日志，
 * 所以这里只做一遍；目标值由 `DEFAULT_LOUDNESS` 给定。
 * @returns 归一后的音轨路径；失败时返回 null（保留原音轨）。
 */
async function normalizeLoudness(run: ToolRun, input: string): Promise<string | null> {
  const target = await run.asset(`remake-loud-${Date.now().toString(36)}.m4a`)
  const ok = await run.ffmpeg(
    ['-y', '-i', input, '-af', loudnormFilter(DEFAULT_LOUDNESS).replace(/:print_format=json$/u, ''), '-c:a', 'aac', target.path],
    '响度归一',
  ).then(() => true, () => false)
  return ok ? target.path : null
}

/**
 * 视频复刻（升级版）：参考解析 → 复刻契约 → 分镜映射 → 逐镜生成 →
 * 声音与字幕 → 时间轴对位合成。
 *
 * 工具名、字段键与任务类型保持不变；旧版“均匀抽帧 + 猜镜头 + 拼接”的
 * 行为被替换为分层流程，中间产物全部落盘，可单镜重跑。
 */

function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

/** 逐一裁剪并拼接成片；每段按目标时长精确对齐（长则裁尾，短则定格补足）。 */
async function assembleTimeline(
  run: ToolRun,
  clips: ReadonlyArray<{ file: string; targetSec: number }>,
  audio: string | null,
  subtitles: string,
  outName: string,
  ratio: string,
): Promise<ToolFile> {
  const target = await run.asset(outName)
  const { width, height } = canvasOf(ratio)
  const args: string[] = ['-y']
  const filters: string[] = []
  for (const [index, clip] of clips.entries()) {
    args.push('-i', clip.file)
    // 精确对齐：先裁到目标时长，不足时以最后一帧补足（tpad），再统一尺寸与帧率。
    const duration = clip.targetSec.toFixed(3)
    filters.push(
      `[${index}:v]trim=duration=${duration},setpts=PTS-STARTPTS,`
      + `tpad=stop_mode=clone:stop_duration=${duration},trim=duration=${duration},setpts=PTS-STARTPTS,`
      + `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p,fps=30[v${index}]`,
    )
  }
  let audioIndex = -1
  if (audio) {
    args.push('-i', audio)
    audioIndex = clips.length
  }
  const concat = clips.map((_clip, index) => `[v${index}]`).join('') + `concat=n=${clips.length}:v=1:a=0[vc]`
  const subtitleFilter = subtitles ? `[vc]subtitles=${subtitles.replace(/\\/g, '/').replace(/:/g, '\\:')}[vout]` : ''
  filters.push(concat, ...(subtitleFilter ? [subtitleFilter] : []))
  args.push('-filter_complex', filters.join(';'), '-map', subtitleFilter ? '[vout]' : '[vc]')
  // 不用 -shortest：音轨短于画面时不应截断镜头；音频按视频长度补齐。
  if (audioIndex >= 0) args.push('-map', `${audioIndex}:a`, '-c:a', 'aac')
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', target.path)
  await run.ffmpeg(args, '对位合成')
  return target
}

async function runVideoClone(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const videos = uploads(input.videos)
  if (videos.length === 0) throw new Error('请先上传参考视频')
  const videoModel = text(input.model)
  const visionModel = text(input.vision_model)
  const asrModel = text(input.asr_model)
  const ttsModel = text(input.tts_model)
  const musicModel = text(input.music_model)
  const prompt = text(input.prompt)
  const ratio = text(input.aspect) || '9:16'
  const maxFrames = count(input.max_frames, 16, 4, 40)
  const keepMusic = input.keep_music === true
  // 'auto' 表示自动检测：ASR 不接受该字面量，留空即由模型自动识别。
  const languageInput = text(input.language)
  const language = languageInput === 'auto' ? '' : languageInput
  // 默认重分段；关闭时原样使用 ASR 时间。
  const resegment = input.resegment === undefined ? true : flag(input.resegment, true)
  const referenceImages = uploads(input.references)
  const edits: Array<Record<string, unknown>> = []

  for (const [videoIndex, video] of videos.entries()) {
    run.progress(videoIndex, videos.length, `解析第 ${videoIndex + 1}/${videos.length} 条参考视频`)
    const info = await run.probeStrict(video.relative)
    // 中间产物目录：ffmpeg 不会自动建父目录，先确保存在。
    const workDir = `remake/work-${videoIndex}-${Date.now().toString(36)}`
    await mkdir(run.absolute(workDir), { recursive: true })

    // 1. 参考解析：场景切分 → 镜头区间。ffmpeg 日志不可见，改让 metadata 过滤器写入文件。
    const sceneMeta = `${workDir}/scene.txt`
    const metaArg = run.absolute(sceneMeta).replace(/\\/g, '/').replace(/:/g, '\\:')
    await run.ffmpeg([
      '-y', '-i', run.absolute(video.relative),
      '-vf', `select='gt(scene,0.3)',metadata=print:file=${metaArg}`,
      '-an', '-f', 'null', '-',
    ], '场景切分').catch(() => undefined)
    const cuts = parseSceneTimes(await run.read(sceneMeta).then(buffer => buffer.toString('utf8'), () => ''))
    const detected = shotsFromCuts(cuts, info.durationSec)
    // 没有检测到切点时退化为等分，保证仍有镜头可分。
    const bounds = (detected.length > 1 ? detected : evenBounds(info.durationSec, maxFrames))
      .slice(0, Math.max(1, Math.min(maxFrames, 12)))

    // 2. 每镜代表帧（中点）+ 台词转写。单镜抽帧失败只跳过该镜，不中断整条复刻。
    const frameFiles: Array<ToolFile | null> = []
    for (const [index, bound] of bounds.entries()) {
      const middle = (bound.startSec + bound.endSec) / 2
      const framePath = `${workDir}/shot-${index}.jpg`
      const ok = await run.ffmpeg([
        '-y', '-ss', String(middle), '-i', run.absolute(video.relative),
        '-frames:v', '1', '-vf', 'scale=min(1280\\,iw):-2', '-q:v', '3',
        run.absolute(framePath),
      ], `抽帧 ${index + 1}/${bounds.length}`).then(() => true, () => false)
      if (!ok) {
        frameFiles.push(null)
        continue
      }
      frameFiles.push(await run.save(`shot-${videoIndex}-${index}.jpg`, await run.read(framePath)))
    }
    const audioPath = `${workDir}/audio.m4a`
    await run.ffmpeg(['-y', '-i', run.absolute(video.relative), '-vn', '-c:a', 'aac', run.absolute(audioPath)], '抽取音轨').catch(() => undefined)
    let speechRaw: unknown
    try {
      const transcript = await run.transcribe({
        name: `${videoIndex}-audio.m4a`,
        bytes: await run.read(audioPath),
        ...(asrModel ? { model: asrModel } : {}),
        ...(language ? { language } : {}),
      })
      speechRaw = transcript.raw
    } catch {
      // 没有音轨或 ASR 不可用时继续无台词复刻。
    }

    // 3. 视觉拆镜：每镜一张代表帧，一次调用。
    // 图片顺序与镜头编号一一对应：跳过的镜头用占位说明保留序号，避免后续错位。
    const images = []
    let included = 0
    for (const [index, frame] of frameFiles.entries()) {
      if (!frame) continue
      included += 1
      images.push({ name: `shot-${index + 1}.jpg`, bytes: await run.read(frame.relative) })
    }
    for (const reference of referenceImages) images.push({ name: reference.name, bytes: await run.read(reference.relative) })
    const raw = included > 0
      ? await run.vision({
        system: '你是影视分镜师。只根据给出的关键帧输出 JSON，不要输出任何解释。',
        prompt: [
          `下面按时间顺序给你 ${included} 张参考视频镜头代表帧，对应 ${bounds.length} 个镜头（文件名 shot-<序号>.jpg 中的序号就是镜头编号；缺号的镜头没有代表帧）。`,
          '输出严格 JSON：{"title":"标题","shots":[{"index":1,"visual":"这一镜画面描述","prompt":"高质量视频生成提示词，写清主体、动作、运镜、环境、光影、风格、画幅"}]}',
          `index 必须是 1 到 ${bounds.length} 的整数。`,
          prompt ? `用户额外要求：${prompt}` : '',
        ].filter(Boolean).join('\n'),
        images,
        ...(visionModel ? { model: visionModel } : {}),
      })
      : ''
    const parsed = parseShotJson(raw, bounds.length)

    // 4. 台词映射：有 ASR 时把整段台词均分到有镜头的区间。
    const spoken = (speechRaw as { segments?: Array<{ start?: number; end?: number; text?: string }> } | undefined)?.segments
    const captions = bounds.map(() => [] as string[])
    if (Array.isArray(spoken) && spoken.length) {
      for (const segment of spoken) {
        const middle = ((Number(segment.start) || 0) + (Number(segment.end) || 0)) / 2
        let target = bounds.findIndex(bound => middle >= bound.startSec && middle < bound.endSec)
        if (target < 0) target = bounds.length - 1
        const line = asText(segment.text).trim()
        const bucket = captions[target]
        if (line && bucket) bucket.push(line)
      }
    }

    // 5. 分镜映射与逐镜生成。
    run.progress(videoIndex, videos.length, `生成第 ${videoIndex + 1}/${videos.length} 条 · ${bounds.length} 个镜头`)
    const clips: Array<{ file: string; targetSec: number }> = []
    const speechClips: Array<{ file: string; startSec: number; durationSec: number; text: string; shotIndex: number }> = []
    for (const [index, bound] of bounds.entries()) {
      const shotIndex = index + 1
      const planned = parsed.shots.find(item => item.index === shotIndex)
      const frame = frameFiles[index]
      const targetSec = Math.max(0.5, bound.endSec - bound.startSec)
      const dialogue = fitLine((captions[index] ?? []).join(' '), Math.max(0.5, targetSec - 0.2))
      const videoPrompt = [
        planned?.prompt || `复刻参考画面：${planned?.visual || '保持原片构图与节奏'}`,
        dialogue ? `角色台词（口型与情绪匹配）：${dialogue}` : '',
        prompt ? `用户要求：${prompt}` : '',
      ].filter(Boolean).join('\n')
      const clip = await run.video({
        prompt: videoPrompt,
        // 向上取整：短镜不因四舍五入变短，模型可能多给，合成时再精确裁齐。
        duration: Math.min(10, Math.max(1, Math.ceil(targetSec))),
        ratio,
        ...(videoModel ? { model: videoModel } : {}),
        ...(frame ? { image: { name: frame.relative.split('/').pop() || 'frame.jpg', bytes: await run.read(frame.relative) } } : {}),
      })
      clips.push({ file: clip.path, targetSec })

      if (dialogue && ttsModel !== '') {
        // 语音合成只接受文本与模型；语言由文本本身决定，不能传给 speech。
        const voice = await run.speech({
          text: dialogue,
          model: ttsModel,
        }).catch(() => null)
        if (voice) {
          const voiceInfo = await run.probe(voice.relative)
          speechClips.push({
            file: voice.path,
            startSec: bound.startSec,
            durationSec: voiceInfo.durationSec || targetSec,
            text: dialogue,
            shotIndex,
          })
        }
      }
      run.progress(videoIndex, videos.length, `第 ${videoIndex + 1}/${videos.length} 条 · 镜头 ${shotIndex}/${bounds.length}`)
    }
    if (clips.length === 0) throw new Error('没有生成任何镜头')

    // 6. 声音：配音按各自入点落到时间轴，而不是首尾相接。
    const voiceTrack = speechClips.length
      ? await (async (): Promise<string | null> => {
        const totalSec = Math.max(...speechClips.map(item => item.startSec + item.durationSec))
        const args = ['-y']
        const filters: string[] = []
        for (const [index, item] of speechClips.entries()) {
          args.push('-i', item.file)
          // 每段先补齐到总长并延迟到入点，再叠加；避免无台词镜头丢掉空隙。
          const delayMs = Math.round(item.startSec * 1000)
          filters.push(`[${index}:a]aresample=48000,adelay=${delayMs}|${delayMs},apad=whole_dur=${totalSec.toFixed(3)}[a${index}]`)
        }
        filters.push(speechClips.map((_item, index) => `[a${index}]`).join('') + `amix=inputs=${speechClips.length}:duration=longest:dropout_transition=0[aout]`)
        const target = await run.asset(`remake-voice-${Date.now().toString(36)}.m4a`)
        args.push('-filter_complex', filters.join(';'), '-map', '[aout]', '-c:a', 'aac', target.path)
        await run.ffmpeg(args, '拼接配音')
        return target.path
      })()
      : null
    let musicTrack: string | null = null
    if (keepMusic && musicModel) {
      try {
        const music = await run.music({
          mode: 'cover',
          model: musicModel,
          reference: { name: 'reference.m4a', bytes: await run.read(audioPath) },
        })
        musicTrack = music.path
      } catch (error) {
        // 音乐复刻失败不阻断复刻，但要如实记录，不能静默丢掉。
        run.log(`音乐复刻失败，继续使用配音轨：${error instanceof Error ? error.message : String(error)}`)
      }
    }

    // 字幕：按配音时间生成 cue，先按阅读速度重分段再做 QC，问题一并返回。
    const rawCues = speechClips.map((item, index) => ({
      id: `speech-${index + 1}`,
      startSec: item.startSec,
      endSec: item.startSec + item.durationSec,
      text: item.text,
    }))
    const captionCues = resegment ? resegmentCaptions(rawCues, { maxCharsPerLine: 20 }) : rawCues
    const captionIssues = checkCaptions(captionCues, { maxCharsPerLine: 20 }).slice(0, 50)
    const toStamp = (seconds: number): string => {
      const ms = Math.round(seconds * 1000)
      const hh = String(Math.floor(ms / 3_600_000)).padStart(2, '0')
      const mm = String(Math.floor(ms / 60_000) % 60).padStart(2, '0')
      const ss = String(Math.floor(ms / 1000) % 60).padStart(2, '0')
      return `${hh}:${mm}:${ss},${String(ms % 1000).padStart(3, '0')}`
    }
    const srt = captionCues.map((cue, index) => `${index + 1}\n${toStamp(cue.startSec)} --> ${toStamp(cue.endSec)}\n${cue.text}\n`).join('\n')
    const subtitleFile = srt ? await run.save(`remake-${Date.now().toString(36)}.srt`, Buffer.from(srt, 'utf8')) : null

    // 7. 时间轴合成：音轨优先配音，音乐作底；字幕烧录。
    let audioInput: string | null = voiceTrack
    // 闪避包络：人声出现时压低音乐，随配音时间生成并写进时间轴记录。
    const duckingEnvelopePoints = duckingEnvelope(
      speechClips.map(item => ({ startSec: item.startSec, endSec: item.startSec + item.durationSec })),
    )
    if (musicTrack) {
      const mixed = await run.asset(`remake-mix-${Date.now().toString(36)}.m4a`)
      await run.ffmpeg([
        '-y', ...(voiceTrack ? ['-i', voiceTrack] : []), '-i', musicTrack,
        // 音乐降到 25% 作底，再与配音混合；闪避包络记录在时间轴里供剪辑端复用。
        '-filter_complex', voiceTrack
          ? '[1:a]volume=0.25[m];[0:a][m]amix=inputs=2:duration=first[a]'
          : '[0:a]volume=0.6[a]',
        '-map', '[a]', '-c:a', 'aac', mixed.path,
      ], '混音')
      audioInput = mixed.path
    }
    // 响度归一：单遍 loudnorm（拿不到第一遍测量值），失败时保留原音轨。
    if (audioInput) {
      const normalized = await normalizeLoudness(run, audioInput)
      if (normalized) audioInput = normalized
    }
    const final = await assembleTimeline(run, clips, audioInput, subtitleFile?.path ?? '', `remake-${Date.now().toString(36)}-${videoIndex}.mp4`, ratio)
    const timeline = {
      version: 1,
      source: video.name,
      durationSec: bounds[bounds.length - 1]?.endSec ?? info.durationSec,
      shots: bounds.map((bound, index) => ({
        index: index + 1,
        startSec: bound.startSec,
        endSec: bound.endSec,
        visual: parsed.shots.find(item => item.index === index + 1)?.visual ?? '',
        caption: (captions[index] ?? []).join(' '),
        clip: clips[index]?.file ?? '',
      })),
      speech: speechClips.map(item => ({
        shotIndex: item.shotIndex,
        startSec: item.startSec,
        durationSec: item.durationSec,
        text: item.text,
        file: item.file,
      })),
      audio: { voice: voiceTrack, music: musicTrack, ducking: duckingEnvelopePoints },
      captionIssues,
    }
    const timelineFile = await run.save(`timeline-${Date.now().toString(36)}-${videoIndex}.json`, Buffer.from(JSON.stringify(timeline, null, 2), 'utf8'))
    edits.push({ source: video.name, title: parsed.title, shots: bounds.length, final, timeline: timelineFile })
  }
  run.progress(videos.length, videos.length, '完成')
  return { edits, count: edits.length }
}

/** Native video remake: analyze the reference, map the plan, generate per shot, align sound and subtitles, assemble. */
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
      maxFiles: 6,
      label: { zh: '一致性参考图（可选）', en: 'Consistency references (optional)' },
      hint: { zh: '人物/产品外观参考，每镜提示词都会带上。', en: 'Identity or product references carried into every shot prompt.' },
    },
    { key: 'vision_model', type: 'model', modelKind: 'vision', label: { zh: '视觉模型', en: 'Vision model' }, hint: modelFieldHint({ zh: '用于拆解镜头与画面描述', en: 'Plans shots and describes frames' }) },
    { key: 'asr_model', type: 'model', modelKind: 'asr', required: false, label: { zh: '语音识别模型（可选）', en: 'Speech model (optional)' }, hint: modelFieldHint({ zh: '用于提取原片台词', en: 'Extracts the reference dialogue' }) },
    { key: 'model', type: 'model', modelKind: 'video', label: { zh: '视频模型', en: 'Video model' }, hint: modelFieldHint({ zh: '逐镜生成视频', en: 'Generates each shot' }) },
    { key: 'tts_model', type: 'model', modelKind: 'audio', required: false, label: { zh: '配音模型（可选）', en: 'Speech model (optional)' }, hint: modelFieldHint({ zh: '为新台词配音并对齐字幕', en: 'Voices the new lines and aligns subtitles' }) },
    { key: 'music_model', type: 'model', modelKind: 'music', required: false, label: { zh: '音乐模型（可选）', en: 'Music model (optional)' }, hint: modelFieldHint({ zh: '保留原片音乐时用于复刻配乐', en: 'Recreates reference music when kept' }) },
    { key: 'keep_music', type: 'switch', defaultValue: false, label: { zh: '保留并复刻原片音乐', en: 'Keep and recreate reference music' } },
    { key: 'resegment', type: 'switch', defaultValue: true, label: { zh: '字幕按阅读速度重分段', en: 'Resegment subtitles by reading speed' } },
    { key: 'language', type: 'select', defaultValue: 'zh', label: { zh: '台词语言', en: 'Dialogue language' }, options: [
      { value: 'zh', label: { zh: '中文', en: 'Chinese' } },
      { value: 'en', label: { zh: '英文', en: 'English' } },
      { value: 'ja', label: { zh: '日文', en: 'Japanese' } },
      { value: 'auto', label: { zh: '自动检测', en: 'Auto detect' } },
    ] },
    { key: 'aspect', type: 'select', defaultValue: '9:16', label: { zh: '画幅', en: 'Aspect ratio' }, options: ['9:16', '16:9', '1:1', '4:3', '3:4'].map(value => ({ value, label: { zh: value, en: value } })) },
    { key: 'max_frames', type: 'number', defaultValue: 16, min: 4, max: 40, label: { zh: '最多镜头数', en: 'Max shots' } },
    { key: 'prompt', type: 'textarea', label: { zh: '补充要求', en: 'Extra instructions' }, placeholder: { zh: '可选：如「换成新人物」「保持原片节奏」', en: 'Optional: new character, keep the pacing' } },
  ],
  run: runVideoClone,
}
