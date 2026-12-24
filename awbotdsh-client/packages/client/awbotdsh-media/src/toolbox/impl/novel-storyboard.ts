import type { ToolExecutor } from '../fields.js'
import { modelFieldHint } from '../fields.js'
import type { ToolRun } from '../run.js'
import { parseJsonReply } from '../../llm.js'
import { extractCharacters, groupScenes, parseParagraphs, storyboardDraft } from '../../pipeline/novel-storyboard.js'
import { count, flag, text, uploads } from './shared.js'

/** 读入正文：上传文件优先，否则用粘贴文本。 */
async function readSource(input: Record<string, unknown>, run: ToolRun): Promise<string> {
  const files = uploads(input.source_file)
  const first = files[0]
  if (first !== undefined) return (await run.read(first.relative)).toString('utf8')
  return text(input.text)
}

/** 模型补充：给每个镜头写一句具体画面提示词，失败时保留本地推断。 */
async function enrichVisuals(run: ToolRun, shots: ReturnType<typeof storyboardDraft>, model: string): Promise<Record<number, string>> {
  if (shots.length === 0) return {}
  try {
    const raw = await run.text({
      system: '你是分镜师。只输出 JSON，不要解释。',
      user: [
        '给下面每个镜头写一句具体的画面提示词（主体、动作、构图、光线），不要文字、字幕或 logo。',
        '输出严格 JSON：{"shots":[{"index":1,"visual":"..."}]}，index 与输入一致。',
        JSON.stringify(shots.map(shot => ({ index: shot.shotIndex, type: shot.shotType, content: shot.content }))),
      ].join('\n'),
      ...(model ? { model } : {}),
    })
    const parsed = parseJsonReply(raw)
    const rows = parsed !== null && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).shots)
      ? (parsed as { shots: unknown[] }).shots : []
    const out: Record<number, string> = {}
    for (const row of rows) {
      if (row === null || typeof row !== 'object') continue
      const item = row as Record<string, unknown>
      const index = Number(item.index)
      if (Number.isInteger(index) && typeof item.visual === 'string' && item.visual.trim()) out[index] = item.visual.trim()
    }
    return out
  } catch (error) {
    run.log(`画面提示词补充失败，保留本地推断：${error instanceof Error ? error.message : String(error)}`)
    return {}
  }
}

/**
 * 小说/剧本 → 分镜脚本 + 角色卡 + 场景卡。
 *
 * 熔炼自 novel-to-storyboard：段落切分、场景聚合、角色统计与镜头类型推断全部本地完成；
 * 只有“给镜头写画面提示词”一步调用 DSH 文本模型（可选）。输出 Markdown 报告 + JSON。
 */
async function runNovelStoryboard(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const source = await readSource(input, run)
  if (!source.trim()) throw new Error('请粘贴小说/剧本正文，或上传 .txt/.md 文件')
  const model = text(input.model)
  run.progress(0, 3, '切分段落与场景')
  const paragraphs = parseParagraphs(source)
  const scenes = groupScenes(paragraphs)
  const characters = extractCharacters(paragraphs)
  const shots = storyboardDraft(scenes)
  run.progress(1, 3, '补充镜头画面提示词')
  const visuals = input.ai_visuals === false ? {} : await enrichVisuals(run, shots, model)
  const enriched = shots.map(shot => ({ ...shot, visual: visuals[shot.shotIndex] ?? shot.content }))
  run.progress(2, 3, '生成报告')
  // 可选：为每个镜头生成首帧图（走本机图像模型网关），后续可直接做图生视频。
  const firstFrames: Array<{ shotIndex: number; image: unknown }> = []
  if (flag(input.firstFrame, false)) {
    const maxShots = count(input.firstFrameLimit, 6, 1, 30)
    const imageModel = text(input.model_image)
    for (const [index, shot] of enriched.slice(0, maxShots).entries()) {
      run.progress(index, Math.min(maxShots, enriched.length), `生成首帧 ${index + 1}/${Math.min(maxShots, enriched.length)}`)
      try {
        const images = await run.image({
          prompt: `${shot.visual}。电影感画面，构图完整，不要文字与字幕。`,
          ...(imageModel ? { model: imageModel } : {}),
          size: text(input.frameSize) || '1280x720',
        })
        const frame = images[0]
        if (frame) firstFrames.push({ shotIndex: shot.shotIndex, image: frame })
      } catch (error) {
        run.log(`第 ${shot.shotIndex} 镜首帧生成失败，已跳过：${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
  const doc = buildDoc(enriched, characters, scenes)
  const json = await run.save(`storyboard-${Date.now().toString(36)}.json`, Buffer.from(JSON.stringify(doc, null, 2), 'utf8'))
  const markdown = await run.save(`storyboard-${Date.now().toString(36)}.md`, Buffer.from(storyboardMarkdown(doc), 'utf8'))
  run.progress(3, 3, '完成')
  return { ...doc, markdown, json, first_frames: firstFrames }
}

/** 把结果渲染成 Markdown 报告。 */
export function storyboardMarkdown(doc: ReturnType<typeof buildDoc>): string {
  const lines: string[] = [
    '# 分镜脚本',
    '',
    `- 总镜头数：${doc.summary.shots}`,
    `- 场景数：${doc.summary.scenes}`,
    `- 角色数：${doc.summary.characters}`,
    '',
    '## 分镜',
  ]
  for (const shot of doc.shots) {
    lines.push('', `### 镜头 ${shot.shotIndex} · ${shot.shotType}`, `场景：${shot.sceneHeader}`, `画面：${shot.visual}`, `色调：${shot.tone}　光线：${shot.light}　音效：${shot.sound}`)
  }
  lines.push('', '## 角色卡')
  for (const character of doc.characters) lines.push('', `### ${character.name}`, `- 提及：${character.mentions}　台词：${character.lines}`, ...character.sampleLines.map(line => `- ${line}`))
  return lines.join('\n')
}

/** 组装文档形状（供 Markdown 与测试共用）。 */
export function buildDoc(
  shots: ReadonlyArray<(ReturnType<typeof storyboardDraft>[number]) & { visual: string }>,
  characters: ReturnType<typeof extractCharacters>,
  scenes: ReturnType<typeof groupScenes>,
) {
  return {
    summary: { shots: shots.length, scenes: scenes.length, characters: characters.length },
    scenes: scenes.map(scene => ({
      sceneIndex: scene.sceneIndex,
      header: scene.header,
      time: scene.time,
      mood: scene.mood,
      speakers: scene.speakers,
    })),
    characters,
    shots,
  }
}

/** 小说转分镜：本地解析 + 可选模型补画面。 */
export const novelStoryboardExecutor: ToolExecutor = {
  fields: [
    { key: 'source_file', type: 'upload', multiple: false, label: { zh: '正文文件（.txt/.md，可选）', en: 'Source file (.txt/.md, optional)' } },
    { key: 'text', type: 'textarea', label: { zh: '或粘贴正文', en: 'Or paste the text' }, hint: { zh: '上传文件时以文件为准；对话模式适合 5000 字以内。', en: 'A file takes precedence; pasting suits texts under 5,000 characters.' } },
    { key: 'ai_visuals', type: 'switch', defaultValue: true, label: { zh: '用模型补充画面提示词', en: 'Enrich visuals with a model' }, hint: { zh: '关闭则只用本地推断的镜头类型与原文。', en: 'Off keeps the local shot-type inference and original text.' } },
    { key: 'model', type: 'model', modelKind: 'text', required: false, label: { zh: '文本模型（可选）', en: 'Text model (optional)' }, hint: modelFieldHint() },
    { key: 'firstFrame', type: 'switch', defaultValue: false, label: { zh: '为镜头生成首帧图', en: 'Generate first-frame images' }, hint: { zh: '按每镜画面提示词出图，可直接用于图生视频。', en: 'Renders each shot visual for image-to-video.' } },
    { key: 'firstFrameLimit', type: 'number', defaultValue: 6, min: 1, max: 30, step: 1, label: { zh: '首帧数量上限', en: 'First-frame limit' }, when: { key: 'firstFrame', equals: true } },
    { key: 'model_image', type: 'model', modelKind: 'image', required: false, label: { zh: '图像模型（首帧用）', en: 'Image model (first frames)' }, hint: modelFieldHint(), when: { key: 'firstFrame', equals: true } },
    { key: 'frameSize', type: 'text', defaultValue: '1280x720', label: { zh: '首帧尺寸', en: 'First-frame size' }, when: { key: 'firstFrame', equals: true } },
  ],
  run: runNovelStoryboard,
}
