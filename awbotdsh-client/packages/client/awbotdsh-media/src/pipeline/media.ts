import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { generateImageFile, generateVideoFile, resolveMediaModel, synthesizeSpeechFile } from '../media/aipdd.js'
import { enhanceVideoFile, probeVolc } from '../media/volc.js'
import { uploadTosFile } from '../media/tos.js'
import {
  beatSpeechText,
  buildImagePrompt,
  buildVideoPrompt,
  imageSizeFor,
  portraitImagePrompt,
  sceneImagePrompt,
} from '../prompts.js'
import type { EpisodeState, ProjectState } from '../types.js'
import { episodeDir, projectDir, writeJson, writeText } from '../store.js'
import type { PipelineContext } from './content.js'

export interface MediaOptions {
  episodes?: number[]
  force?: boolean
  /** 节点配置：覆盖本节点所有条目的提示词；空则沿用自动拼装。 */
  prompt?: string
  /** 节点配置：覆盖图片尺寸（如 1024x1024）；空则按项目画面比例推导。 */
  size?: string
  /** 节点配置：覆盖画面比例（如 16:9）；空则用项目风格里的比例。 */
  ratio?: string
  /** 节点配置：覆盖单段时长（秒）。 */
  durationSec?: number
  /** 节点配置：视频分辨率（720p / 1080p）。 */
  resolution?: string
  /** 节点配置：生成后用火山 AI MediaKit 做超清增强。 */
  superResolution?: boolean
  /** 资产库生成的公开参考 URL（外链或本地签名链接）。 */
  references?: string[]
  /** 节点配置：本次生成使用的图片模型 id；空则用设置里的默认模型。 */
  imageModel?: string
  /** 节点配置：本次生成使用的视频模型 id；空则用设置里的默认模型。 */
  videoModel?: string
}

interface MediaOutcome {
  done: number
  skipped: number
  failed: number
  files: string[]
}

function slug(raw: string, fallback: string): string {
  const text = (raw || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 40)
  return text || fallback
}

function relativeOf(pipe: PipelineContext, file: string): string {
  return relative(projectDir(pipe.workspaceDir, pipe.project.id), file).replace(/\\/g, '/')
}

function absolute(pipe: PipelineContext, rel: string | undefined): string | null {
  return rel ? join(projectDir(pipe.workspaceDir, pipe.project.id), rel) : null
}

async function exists(file: string | null): Promise<boolean> {
  if (!file) return false
  try {
    return (await stat(file)).isFile()
  } catch {
    return false
  }
}

async function mapLimit<T>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
  signal: AbortSignal,
): Promise<void> {
  let cursor = 0
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length || 1)) }, async () => {
    while (true) {
      if (signal.aborted) throw signal.reason ?? new Error('操作已取消')
      const index = cursor
      cursor += 1
      const item = items[index]
      if (item === undefined) return
      await worker(item, index)
    }
  })
  await Promise.all(runners)
}

function selectedEpisodes(project: ProjectState, episodes?: number[]): EpisodeState[] {
  if (!episodes || episodes.length === 0) return project.episodes
  return project.episodes.filter(episode => episodes.includes(episode.index))
}

function markMedia(pipe: PipelineContext, status: 'running' | 'done' | 'failed'): void {
  pipe.project.stages.media = status
}

export async function generatePortraits(pipe: PipelineContext, options: MediaOptions = {}): Promise<MediaOutcome> {
  const { project, settings } = pipe
  if (project.characters.length === 0) throw new Error('还没有人物卡：先规划人物卡再生成定妆照')
  markMedia(pipe, 'running')
  await pipe.save()
  const outcome: MediaOutcome = { done: 0, skipped: 0, failed: 0, files: [] }
  const failures: string[] = []
  const model = await resolveMediaModel(pipe.ctx, 'image', options.imageModel || settings.imageModel, pipe.signal)
  const size = options.size || imageSizeFor(options.ratio || project.style.aspectRatio)
  pipe.progress(0, project.characters.length, '生成人物定妆照')
  let index = 0
  for (const character of project.characters) {
    index += 1
    pipe.signal.throwIfAborted()
    const destWithoutExt = join(projectDir(pipe.workspaceDir, project.id), 'characters', `${slug(character.name, `character-${index}`)}-portrait`)
    if (!options.force && await exists(absolute(pipe, character.portraitFile))) {
      outcome.skipped += 1
      pipe.progress(index, project.characters.length, `跳过 ${character.name}`)
      continue
    }
    try {
      const prompt = options.prompt || character.portraitPrompt || portraitImagePrompt(project, character, options.ratio)
      const references = await materializeReferenceUrls(pipe, options.references)
      const file = await generateImageFile(pipe.ctx, {
        prompt,
        model,
        size,
        ...(references.length ? { referencePaths: references } : {}),
        destWithoutExt,
        signal: pipe.signal,
      })
      character.portraitFile = relativeOf(pipe, file)
      outcome.done += 1
      outcome.files.push(character.portraitFile)
      await pipe.save()
    } catch (error) {
      outcome.failed += 1
      failures.push(`${character.name}：${error instanceof Error ? error.message : String(error)}`)
    }
    pipe.progress(index, project.characters.length, `定妆照 ${index}/${project.characters.length}`)
  }
  markMedia(pipe, failures.length > 0 ? 'failed' : 'done')
  await pipe.save()
  if (failures.length > 0) throw new Error(`人物定妆照有 ${failures.length} 项失败：${failures.slice(0, 3).join('；')}`)
  return outcome
}

export async function generateSceneImages(pipe: PipelineContext, options: MediaOptions = {}): Promise<MediaOutcome> {
  const { project, settings } = pipe
  if (project.scenes.length === 0) throw new Error('还没有场景：先规划场景再生成场景图')
  markMedia(pipe, 'running')
  await pipe.save()
  const outcome: MediaOutcome = { done: 0, skipped: 0, failed: 0, files: [] }
  const failures: string[] = []
  const model = await resolveMediaModel(pipe.ctx, 'image', options.imageModel || settings.imageModel, pipe.signal)
  const size = options.size || imageSizeFor(options.ratio || project.style.aspectRatio)
  pipe.progress(0, project.scenes.length, '生成场景图')
  let index = 0
  for (const scene of project.scenes) {
    index += 1
    pipe.signal.throwIfAborted()
    const destWithoutExt = join(projectDir(pipe.workspaceDir, project.id), 'scenes', slug(scene.name, `scene-${index}`))
    if (!options.force && await exists(absolute(pipe, scene.imageFile))) {
      outcome.skipped += 1
      pipe.progress(index, project.scenes.length, `跳过 ${scene.name}`)
      continue
    }
    try {
      const prompt = options.prompt || scene.imagePrompt || sceneImagePrompt(project, scene, options.ratio)
      const references = await materializeReferenceUrls(pipe, options.references)
      const file = await generateImageFile(pipe.ctx, {
        prompt,
        model,
        size,
        ...(references.length ? { referencePaths: references } : {}),
        destWithoutExt,
        signal: pipe.signal,
      })
      scene.imageFile = relativeOf(pipe, file)
      outcome.done += 1
      outcome.files.push(scene.imageFile)
      await pipe.save()
    } catch (error) {
      outcome.failed += 1
      failures.push(`${scene.name}：${error instanceof Error ? error.message : String(error)}`)
    }
    pipe.progress(index, project.scenes.length, `场景图 ${index}/${project.scenes.length}`)
  }
  markMedia(pipe, failures.length > 0 ? 'failed' : 'done')
  await pipe.save()
  if (failures.length > 0) throw new Error(`场景图有 ${failures.length} 项失败：${failures.slice(0, 3).join('；')}`)
  return outcome
}


const REFERENCE_MAX_BYTES = 20 * 1024 * 1024

/** 把资产库给的参考 URL 物化为本地文件，供需要 multipart 的图片接口使用。 */
async function materializeReferenceUrls(pipe: PipelineContext, urls: string[] | undefined): Promise<string[]> {
  const list = (urls || []).filter(url => /^https?:\/\//i.test(url)).slice(0, 4)
  const out: string[] = []
  for (const url of list) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(60_000) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const bytes = Buffer.from(await response.arrayBuffer())
      if (bytes.byteLength > REFERENCE_MAX_BYTES) throw new Error('参考文件超过 20MB')
      const type = response.headers.get('content-type') || ''
      const ext = type.includes('png') ? '.png' : type.includes('jpeg') ? '.jpg' : type.includes('webp') ? '.webp' : type.includes('mp4') ? '.mp4' : '.bin'
      const dir = join(projectDir(pipe.workspaceDir, pipe.project.id), '.media-refs')
      await mkdir(dir, { recursive: true })
      const file = join(dir, `${createHash('sha256').update(url).digest('hex').slice(0, 24)}${ext}`)
      await writeFile(file, bytes)
      out.push(file)
    } catch (error) {
      pipe.log(`参考素材拉取失败（${url.slice(0, 80)}）：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return out
}

function frameReferences(pipe: PipelineContext, episode: EpisodeState, beatIndex: number): string[] {
  const beat = episode.beats[beatIndex]
  if (beat === undefined) return []
  const refs: string[] = []
  const scene = pipe.project.scenes.find(item => item.name === beat.scene)
  const sceneFile = absolute(pipe, scene?.imageFile)
  if (sceneFile) refs.push(sceneFile)
  for (const name of beat.characters.slice(0, 3)) {
    const character = pipe.project.characters.find(item => item.name === name || item.aliases.includes(name))
    const file = absolute(pipe, character?.portraitFile)
    if (file) refs.push(file)
  }
  return refs.slice(0, 4)
}

export async function generateFrames(pipe: PipelineContext, options: MediaOptions = {}): Promise<MediaOutcome> {
  const { project, settings } = pipe
  const episodes = selectedEpisodes(project, options.episodes)
  const total = episodes.reduce((sum, episode) => sum + episode.beats.length, 0)
  if (total === 0) throw new Error('还没有剧本，无法生成首帧')
  markMedia(pipe, 'running')
  await pipe.save()
  const outcome: MediaOutcome = { done: 0, skipped: 0, failed: 0, files: [] }
  const failures: string[] = []
  const model = await resolveMediaModel(pipe.ctx, 'image', options.imageModel || settings.imageModel, pipe.signal)
  const size = options.size || imageSizeFor(options.ratio || project.style.aspectRatio)
  let done = 0
  pipe.progress(0, total, '生成首帧')
  for (const episode of episodes) {
    for (let index = 0; index < episode.beats.length; index += 1) {
      const beat = episode.beats[index]
      if (beat === undefined) continue
      pipe.signal.throwIfAborted()
      done += 1
      const destWithoutExt = join(episodeDir(pipe.workspaceDir, project.id, episode.index), 'frames', `beat_${String(beat.index).padStart(3, '0')}`)
      if (!options.force && await exists(absolute(pipe, beat.frameFile))) {
        outcome.skipped += 1
        pipe.progress(done, total, `跳过第 ${episode.index} 集 Beat ${beat.index}`)
        continue
      }
      try {
        const scene = project.scenes.find(item => item.name === beat.scene)
        const prompt = options.prompt || beat.imagePrompt || buildImagePrompt(project, beat, scene, project.characters)
        const references = await materializeReferenceUrls(pipe, options.references)
        const file = await generateImageFile(pipe.ctx, {
          prompt,
          model,
          size,
          referencePaths: [...frameReferences(pipe, episode, index), ...references].slice(0, 4),
          destWithoutExt,
          signal: pipe.signal,
        })
        beat.frameFile = relativeOf(pipe, file)
        outcome.done += 1
        outcome.files.push(beat.frameFile)
        await pipe.save()
      } catch (error) {
        outcome.failed += 1
        failures.push(`E${episode.index} Beat ${beat.index}：${error instanceof Error ? error.message : String(error)}`)
      }
      pipe.progress(done, total, `首帧 ${done}/${total}`)
    }
    episode.stages.media = failures.length > 0 ? 'failed' : 'running'
    await pipe.save()
  }
  markMedia(pipe, failures.length > 0 ? 'failed' : 'done')
  await pipe.save()
  if (failures.length > 0) throw new Error(`首帧有 ${failures.length} 项失败：${failures.slice(0, 3).join('；')}`)
  return outcome
}

export async function generateVideos(pipe: PipelineContext, options: MediaOptions = {}): Promise<MediaOutcome> {
  const { project, settings } = pipe
  const episodes = selectedEpisodes(project, options.episodes)
  const items = episodes.flatMap(episode => episode.beats.map(beat => ({ episode, beat })))
  if (items.length === 0) throw new Error('还没有分镜，无法生成视频')
  markMedia(pipe, 'running')
  await pipe.save()
  const outcome: MediaOutcome = { done: 0, skipped: 0, failed: 0, files: [] }
  const failures: string[] = []
  const model = await resolveMediaModel(pipe.ctx, 'video', options.videoModel || settings.videoModel, pipe.signal)
  const resolution = options.resolution || '720p'
  if (options.superResolution) {
    const volc = await probeVolc(pipe.ctx)
    if (!volc.available) throw new Error(`超清增强需要火山 AI MediaKit：${volc.detail ?? ''}`)
  }
  let done = 0
  pipe.progress(0, items.length, '生成视频片段')
  await mapLimit(items, Math.max(1, Math.min(settings.mediaConcurrency, 2)), async (item) => {
    pipe.signal.throwIfAborted()
    const { episode, beat } = item
    done += 1
    const destWithoutExt = join(episodeDir(pipe.workspaceDir, project.id, episode.index), 'videos', `beat_${String(beat.index).padStart(3, '0')}`)
    if (!options.force && await exists(absolute(pipe, beat.videoFile))) {
      outcome.skipped += 1
      pipe.progress(done, items.length, `跳过 E${episode.index} Beat ${beat.index}`)
      return
    }
    try {
      const firstFrame = absolute(pipe, beat.frameFile)
      let firstFrameUrl = ''
      if (firstFrame) {
        const assets = pipe.ctx.get('awbotdshPlatformAssets') as { upload(input: { path: string; filename?: string }): Promise<{ url: string }> } | undefined
        if (assets !== undefined) {
          try {
            firstFrameUrl = (await assets.upload({
              path: firstFrame,
              filename: beat.frameFile?.split('/').pop() || `beat_${beat.index}.png`,
            })).url
            pipe.log('首帧已上传平台数字资产')
          } catch (error) {
            pipe.log(`平台数字资产上传失败：${error instanceof Error ? error.message : String(error)}`)
          }
        }
        if (!firstFrameUrl && settings.tosEnabled && settings.tosUseForVideoFrame) {
          try {
            const uploaded = await uploadTosFile(pipe.ctx, settings, {
              filePath: firstFrame,
              projectId: project.id,
              relative: beat.frameFile || `ep${episode.index}/frames/beat_${beat.index}.png`,
            })
            firstFrameUrl = uploaded.publicUrl || uploaded.url
            pipe.log(`TOS 首帧已上传：${uploaded.key}`)
          } catch (error) {
            pipe.log(`TOS 首帧上传失败，回退 data URL：${error instanceof Error ? error.message : String(error)}`)
          }
        }
      }
      const file = await generateVideoFile(pipe.ctx, {
        prompt: options.prompt || buildVideoPrompt(project, beat),
        model,
        ...(firstFrame ? { firstFramePath: firstFrame } : {}),
        ...(firstFrameUrl ? { firstFrameUrl } : {}),
        durationSec: options.durationSec || beat.durationSec,
        ratio: options.ratio || project.style.aspectRatio,
        resolution,
        ...(options.references && options.references.length ? { referenceUrls: options.references.slice(0, 8) } : {}),
        destWithoutExt,
        signal: pipe.signal,
      })
      let videoRel = relativeOf(pipe, file)
      if (options.superResolution) {
        pipe.progress(done, items.length, `超清增强 E${episode.index} Beat ${beat.index}`)
        try {
          const enhanced = await enhanceVideoFile(pipe.ctx, {
            inputPath: join(projectDir(pipe.workspaceDir, project.id), videoRel),
            destWithoutExt: `${destWithoutExt}-hd`,
            signal: pipe.signal,
            resolution: '1080p',
          })
          videoRel = relativeOf(pipe, enhanced)
        } catch (error) {
          pipe.log(`超清增强失败，保留原始片段：${error instanceof Error ? error.message : String(error)}`)
        }
      }
      beat.videoFile = videoRel
      outcome.done += 1
      outcome.files.push(beat.videoFile)
      await pipe.save()
    } catch (error) {
      outcome.failed += 1
      failures.push(`E${episode.index} Beat ${beat.index}：${error instanceof Error ? error.message : String(error)}`)
    }
    pipe.progress(done, items.length, `视频 ${done}/${items.length}`)
  }, pipe.signal)
  markMedia(pipe, failures.length > 0 ? 'failed' : 'done')
  await pipe.save()
  if (failures.length > 0) throw new Error(`视频有 ${failures.length} 项失败：${failures.slice(0, 3).join('；')}`)
  return outcome
}

function srtTimestamp(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  const hh = String(Math.floor(total / 3600)).padStart(2, '0')
  const mm = String(Math.floor((total % 3600) / 60)).padStart(2, '0')
  const ss = String(total % 60).padStart(2, '0')
  return `${hh}:${mm}:${ss},000`
}

function buildSrt(episode: EpisodeState): string {
  let cursor = 0
  let sequence = 0
  const blocks: string[] = []
  for (const beat of episode.beats) {
    const start = cursor
    cursor += beat.durationSec
    const text = beatSpeechText(beat).replace(/\n/g, ' ').trim()
    if (!text) continue
    sequence += 1
    blocks.push(`${sequence}\n${srtTimestamp(start)} --> ${srtTimestamp(cursor)}\n${text}\n`)
  }
  return blocks.join('\n')
}

export async function generateAudio(pipe: PipelineContext, options: MediaOptions = {}): Promise<MediaOutcome> {
  const { project, settings } = pipe
  const episodes = selectedEpisodes(project, options.episodes)
  const items = episodes.flatMap(episode => episode.beats.filter(beat => beatSpeechText(beat)).map(beat => ({ episode, beat })))
  if (items.length === 0) throw new Error('还没有台词或旁白，无法生成配音')
  markMedia(pipe, 'running')
  await pipe.save()
  const outcome: MediaOutcome = { done: 0, skipped: 0, failed: 0, files: [] }
  const failures: string[] = []
  const model = await resolveMediaModel(pipe.ctx, 'audio', settings.ttsModel, pipe.signal)
  let done = 0
  pipe.progress(0, items.length, '生成配音')
  await mapLimit(items, settings.mediaConcurrency, async (item) => {
    pipe.signal.throwIfAborted()
    const { episode, beat } = item
    done += 1
    const destWithoutExt = join(episodeDir(pipe.workspaceDir, project.id, episode.index), 'audio', `beat_${String(beat.index).padStart(3, '0')}`)
    if (!options.force && await exists(absolute(pipe, beat.audioFile))) {
      outcome.skipped += 1
      pipe.progress(done, items.length, `跳过 E${episode.index} Beat ${beat.index}`)
      return
    }
    try {
      const file = await synthesizeSpeechFile(pipe.ctx, {
        input: beatSpeechText(beat),
        model,
        voice: settings.ttsVoice || 'alloy',
        format: 'mp3',
        destWithoutExt,
        signal: pipe.signal,
      })
      beat.audioFile = relativeOf(pipe, file)
      outcome.done += 1
      outcome.files.push(beat.audioFile)
      await pipe.save()
    } catch (error) {
      outcome.failed += 1
      failures.push(`E${episode.index} Beat ${beat.index}：${error instanceof Error ? error.message : String(error)}`)
    }
    pipe.progress(done, items.length, `配音 ${done}/${items.length}`)
  }, pipe.signal)
  for (const episode of episodes) {
    const srt = buildSrt(episode)
    if (srt) {
      const rel = `ep${String(episode.index).padStart(3, '0')}/subtitles.srt`
      await writeText(join(projectDir(pipe.workspaceDir, project.id), rel), srt)
      episode.srtFile = rel
    }
    episode.stages.media = failures.length > 0 ? 'failed' : 'done'
  }
  markMedia(pipe, failures.length > 0 ? 'failed' : 'done')
  await pipe.save()
  if (failures.length > 0) throw new Error(`配音有 ${failures.length} 项失败：${failures.slice(0, 3).join('；')}`)
  return outcome
}

function runProcess(
  command: string,
  args: string[],
  signal: AbortSignal,
  timeoutMs: number,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    let stdout = ''
    const timer = setTimeout(() => { child.kill(); reject(new Error(`${command} 超时`)) }, timeoutMs)
    const abort = () => { child.kill(); reject(new Error('操作已取消')) }
    signal.addEventListener('abort', abort, { once: true })
    child.stdout.on('data', (chunk: Buffer) => { stdout = (stdout + chunk.toString()).slice(-4000) })
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-4000) })
    child.on('error', (error) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      resolve({ code: code ?? 1, stdout, stderr })
    })
  })
}

async function hasFfmpeg(signal: AbortSignal): Promise<boolean> {
  try {
    const result = await runProcess('ffmpeg', ['-version'], signal, 10_000)
    return result.code === 0
  } catch {
    return false
  }
}

export async function composeEpisodes(pipe: PipelineContext, options: MediaOptions = {}): Promise<Record<string, unknown>> {
  const { project } = pipe
  const episodes = selectedEpisodes(project, options.episodes).filter(episode => episode.beats.some(beat => beat.videoFile))
  if (episodes.length === 0) throw new Error('还没有视频片段，无法合成')
  project.stages.compose = 'running'
  await pipe.save()
  const ffmpeg = await hasFfmpeg(pipe.signal)
  const results: Array<Record<string, unknown>> = []
  pipe.progress(0, episodes.length, '合成成片')
  let index = 0
  for (const episode of episodes) {
    index += 1
    pipe.signal.throwIfAborted()
    const dir = episodeDir(pipe.workspaceDir, project.id, episode.index)
    const composeRel = `ep${String(episode.index).padStart(3, '0')}/compose.json`
    const items = episode.beats.map(beat => ({
      beat: beat.index,
      title: beat.title,
      durationSec: beat.durationSec,
      frameFile: beat.frameFile || null,
      videoFile: beat.videoFile || null,
      audioFile: beat.audioFile || null,
      text: beatSpeechText(beat),
    }))
    let finalFile: string | null = null
    let note = 'ffmpeg 不可用：已写出合成清单，逐段产物保留'
    if (ffmpeg) {
      try {
        const ffDir = join(dir, 'compose')
        await mkdir(ffDir, { recursive: true })
        const parts: string[] = []
        for (const beat of episode.beats) {
          if (!beat.videoFile) continue
          const video = absolute(pipe, beat.videoFile)
          if (video === null) continue
          const audio = absolute(pipe, beat.audioFile)
          if (audio) {
            const out = join(ffDir, `beat_${String(beat.index).padStart(3, '0')}.mp4`)
            const mux = await runProcess('ffmpeg', ['-y', '-i', video, '-i', audio, '-c:v', 'copy', '-c:a', 'aac', '-shortest', out], pipe.signal, 10 * 60 * 1000)
            if (mux.code !== 0) throw new Error(mux.stderr || 'ffmpeg 混流失败')
            parts.push(out)
          } else {
            parts.push(video)
          }
        }
        if (parts.length === 0) throw new Error('没有可合成的视频片段')
        const listFile = join(ffDir, 'concat.txt')
        await writeText(listFile, parts.map(file => `file '${file.replace(/'/g, "'\\''")}'`).join('\n') + '\n')
        const final = join(dir, 'final.mp4')
        const concat = await runProcess('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', final], pipe.signal, 30 * 60 * 1000)
        if (concat.code !== 0) throw new Error(concat.stderr || 'ffmpeg 拼接失败')
        finalFile = final
        const srt = absolute(pipe, episode.srtFile)
        if (srt) {
          const subbed = join(dir, 'final.subtitled.mp4')
          const embed = await runProcess('ffmpeg', ['-y', '-i', final, '-i', srt, '-c', 'copy', '-c:s', 'mov_text', subbed], pipe.signal, 10 * 60 * 1000)
          if (embed.code === 0) finalFile = subbed
        }
        note = finalFile.endsWith('final.subtitled.mp4') ? '已合成并嵌入字幕' : '已合成'
      } catch (error) {
        note = `ffmpeg 合成失败：${error instanceof Error ? error.message.slice(0, 600) : String(error)}`
      }
    }
    if (finalFile) {
      episode.finalFile = relativeOf(pipe, finalFile)
      episode.stages.compose = 'done'
    } else {
      delete episode.finalFile
      episode.stages.compose = 'failed'
    }
    await writeJson(join(dir, 'compose.json'), {
      episode: episode.index,
      title: episode.title,
      composed: Boolean(finalFile),
      note,
      items,
      subtitles: episode.srtFile || null,
      finalFile: episode.finalFile || null,
    })
    episode.composeFile = composeRel
    results.push({ episode: episode.index, composed: Boolean(finalFile), finalFile: episode.finalFile || null, note })
    await pipe.save()
    pipe.progress(index, episodes.length, `合成第 ${episode.index} 集`)
  }
  project.stages.compose = results.every(item => item.composed) ? 'done' : 'failed'
  await pipe.save()
  return { ffmpeg, results }
}

export interface EnhanceOptions extends MediaOptions {
  resolution?: string
  scene?: string
  toolVersion?: string
  engine?: 'auto' | 'volc' | 'local'
}

function targetShortSide(resolution?: string): number {
  const match = /(\d{3,4})/u.exec(resolution || '')
  const value = match ? Number(match[1]) : 1080
  return Math.min(2160, Math.max(480, Number.isFinite(value) ? value : 1080))
}

async function videoSize(pipe: PipelineContext, file: string): Promise<string> {
  try {
    const result = await runProcess('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height', '-of', 'csv=s=x:p=0', file,
    ], pipe.signal, 30_000)
    const match = /(\d+)x(\d+)/u.exec(result.stdout)
    return match ? `${match[1]}x${match[2]}` : ''
  } catch {
    return ''
  }
}

/** 本机 ffmpeg 增强：lanczos 把短边拉到目标尺寸并轻锐化，产物仍是本地文件。 */
async function enhanceVideoLocal(pipe: PipelineContext, source: string, dest: string, side: number): Promise<Record<string, unknown>> {
  const before = await videoSize(pipe, source)
  if (before) {
    const [width, height] = before.split('x').map(Number)
    if (Math.min(width ?? 0, height ?? 0) >= side) return { engine: '本机 ffmpeg', from: before, to: before, skipped: `成片已是 ${before}，短边不低于 ${side}，无需放大` }
  }
  const scale = `scale='if(gt(iw,ih),-2,${side})':'if(gt(iw,ih),${side},-2)':flags=lanczos`
  const result = await runProcess('ffmpeg', [
    '-y', '-i', source, '-vf', `${scale},unsharp=5:5:0.6:5:5:0.0`,
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '17', '-pix_fmt', 'yuv420p',
    '-c:a', 'copy', '-movflags', '+faststart', dest,
  ], pipe.signal, 30 * 60 * 1000)
  if (result.code !== 0) throw new Error(result.stderr.slice(-600) || 'ffmpeg 增强失败')
  return { engine: '本机 ffmpeg', from: before || '未知', to: await videoSize(pipe, dest) || '未知', note: 'lanczos 放大 + 轻锐化，属于本地重编码，不是 AI 超分' }
}

/** 成片画质增强：优先 AIPDD 多模态插件的火山 MediaKit 超分通道，没有火山 Key 时退回本机 ffmpeg 放大。 */
export async function enhanceEpisodes(pipe: PipelineContext, options: EnhanceOptions = {}): Promise<Record<string, unknown>> {
  const { project } = pipe
  const episodes = selectedEpisodes(project, options.episodes).filter(episode => episode.finalFile)
  if (episodes.length === 0) throw new Error('还没有合成成片，无法增强：先跑 drama_media(compose) 或 drama_run(through=final)')
  const engine = options.engine || 'auto'
  const volc = engine === 'local' ? null : await probeVolc(pipe.ctx)
  const useVolc = Boolean(volc?.available)
  if (engine === 'volc' && !useVolc) throw new Error(`火山 MediaKit 未就绪：${volc?.detail}`)
  if (!useVolc && !(await hasFfmpeg(pipe.signal))) {
    throw new Error(`成片增强未就绪：火山 MediaKit 不可用（${volc?.detail || '未启用'}），本机也没有 ffmpeg 可用。`)
  }
  const side = targetShortSide(options.resolution)
  const results: Array<Record<string, unknown>> = []
  pipe.progress(0, episodes.length, '成片增强')
  let index = 0
  for (const episode of episodes) {
    index += 1
    pipe.signal.throwIfAborted()
    const source = absolute(pipe, episode.finalFile)
    if (!source) throw new Error(`第 ${episode.index} 集成片文件不存在：${episode.finalFile}`)
    const dir = episodeDir(pipe.workspaceDir, project.id, episode.index)
    const destWithoutExt = join(dir, 'final.enhanced')
    const enhanced = `${destWithoutExt}.mp4`
    const exists = await stat(enhanced).then(info => info.isFile()).catch(() => false)
    if (exists && !options.force) {
      episode.enhancedFile = relativeOf(pipe, enhanced)
      results.push({ episode: episode.index, enhanced: episode.enhancedFile, skipped: true })
      continue
    }
    try {
      let detail: Record<string, unknown>
      let file = enhanced
      if (useVolc && volc) {
        file = await enhanceVideoFile(pipe.ctx, {
          inputPath: source,
          destWithoutExt,
          signal: pipe.signal,
          ...(options.resolution ? { resolution: options.resolution } : {}),
          ...(options.scene ? { scene: options.scene } : {}),
          ...(options.toolVersion ? { toolVersion: options.toolVersion } : {}),
        })
        detail = { engine: '火山 AI MediaKit', from: await videoSize(pipe, source), to: await videoSize(pipe, file) }
      } else {
        detail = await enhanceVideoLocal(pipe, source, file, side)
        if (detail.skipped) file = source
      }
      episode.enhancedFile = relativeOf(pipe, file)
      results.push({ episode: episode.index, enhanced: episode.enhancedFile, ...detail })
    } catch (error) {
      results.push({ episode: episode.index, error: error instanceof Error ? error.message.slice(0, 400) : String(error) })
    }
    await pipe.save()
    pipe.progress(index, episodes.length, `增强第 ${episode.index} 集`)
  }
  await pipe.save()
  return { gateway: useVolc ? '火山 AI MediaKit' : '本机 ffmpeg', results }
}
