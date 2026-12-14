import { promptPresetValue } from './story/prompt-presets.js'
import type { Beat, CharacterCard, IngestBible, ProjectState, SceneCard } from './types.js'

const JSON_RULE = '只输出一个合法 JSON 对象，不要 Markdown 代码块，不要解释。'

function styleClause(project: ProjectState, key: string): string {
  const value = promptPresetValue(project, key).trim()
  return value ? ` 风格要求：${value}` : ''
}

function withStyle(base: string, style: string): string {
  const value = style.trim()
  return value ? `${base} ${value}` : base
}

export interface PromptPair {
  system: string
  user: string
}

export function chunkSummaryPrompt(chunk: string, index: number, total: number): PromptPair {
  return {
    system:
      '你是资深影视编剧与小说编辑。阅读小说片段，提取对改编有用的客观事实：人物（姓名、外貌、性格）、地点、关键事件。' +
      '保持原文人名与事实，不要编造。' + JSON_RULE,
    user:
      `这是第 ${index + 1}/${total} 段小说。\n\n${chunk}\n\n` +
      '输出 JSON：{"summary":"本段摘要","characters":[{"name":"","appearance":"","personality":""}],"events":["关键事件"]}',
  }
}

export function biblePrompt(summaries: string[], sourceTitle: string): PromptPair {
  return {
    system:
      '你是影视总编剧。把小说片段摘要合并成一份可用于改编的设定集。' +
      '人物必须同名合并，外貌与性格取最一致的信息；不要新增原文没有的核心人物。' + JSON_RULE,
    user:
      `作品名：${sourceTitle}\n\n片段摘要：\n${summaries.join('\n---\n')}\n\n` +
      '输出 JSON：{"title":"","logline":"一句话故事","genre":"","setting":"时代与世界观",' +
      '"characters":[{"name":"","role":"主角/反派/配角","age":"","appearance":"","personality":""}],' +
      '"chapters":[{"title":"","summary":""}]}',
  }
}

export function episodesPrompt(bible: IngestBible, count: number): PromptPair {
  const cast = bible.characters.map(item => `${item.name}（${item.role}）：${item.personality}`).join('\n')
  return {
    system:
      '你是竖屏影视主编。把故事拆成有强钩子的连续影视集：每集 60-90 秒，3-5 个关键事件，开场 3 秒抓人，结尾留悬念。' +
      '不得新增设定集之外的核心人物。' + JSON_RULE,
    user:
      `设定集：\n${JSON.stringify(bible, null, 2)}\n\n人物速览：\n${cast}\n\n` +
      `请拆成恰好 ${count} 集。输出 JSON：{"episodes":[{"title":"","summary":"本集剧情","keyEvents":[""],"hook":"结尾悬念"}]}`,
  }
}

export function storyPrompt(
  project: ProjectState,
  episode: { index: number; title: string; summary: string; keyEvents: string[]; hook: string },
  previousHook: string,
): PromptPair {
  return {
    system:
      '你是影视总编剧。把一集大纲扩写成可直接改写成分镜的故事稿：' +
      '只写镜头能拍出来的动作、对白与场景；对白短促口语化；结尾必须落在给出的钩子上。' +
      '不要写心理活动以外无法拍摄的内容，不要新增设定集之外的核心人物。' +
      styleClause(project, 'story.style') + JSON_RULE,
    user:
      `设定集：${JSON.stringify({ setting: project.bible?.setting, genre: project.bible?.genre, logline: project.bible?.logline })}\n` +
      `人物：${project.bible?.characters.map(item => `${item.name}（${item.role}）：${item.appearance}；${item.personality}`).join('\n') || '（按设定集）'}\n` +
      `上一集钩子：${previousHook || '（第一集）'}\n\n` +
      `本集：第 ${episode.index} 集 · ${episode.title}\n大纲：${episode.summary}\n关键事件：${episode.keyEvents.join('；')}\n结尾钩子：${episode.hook}\n\n` +
      '输出 JSON：{"story":"600-1200 字故事稿","hook":"结尾钩子确认","notes":"改编注意点"}',
  }
}

export function optimizeStoryPrompt(project: ProjectState, episodeTitle: string, story: string, notes: string): PromptPair {
  return {
    system:
      '你是影视总编剧兼导演。在不改变剧情事实与人物的前提下，强化冲突、节奏与画面感：' +
      '开场三秒抓人，删除重复解释，对白更短，结尾钩子更明确。' +
      styleClause(project, 'story.style') + JSON_RULE,
    user:
      `作品设定：${project.bible?.logline || ''}\n本集：${episodeTitle}\n\n原故事：\n${story}\n\n` +
      `优化要求：${notes || '节奏更紧、冲突更强、画面更具体'}\n\n` +
      '输出 JSON：{"story":"优化后的故事稿","changes":["主要改动"]}',
  }
}

export function scriptPrompt(
  project: ProjectState,
  episode: { title: string; summary: string; story: string; keyEvents: string[] },
  characters: CharacterCard[],
  scenes: SceneCard[],
  targetBeats: number,
): PromptPair {
  const cast = characters.map(item => `${item.name}：${item.appearance || '外貌未定'}；${item.personality || ''}`).join('\n')
  const sceneBrief = scenes.map(item => `${item.name}：${item.description}`).join('\n')
  return {
    system:
      '你是影视分镜编剧。把一集故事写成可直接生产的连续镜头（beat）。要求：' +
      '1) 只使用给定人物与场景，台词口语化、短促；' +
      '2) 每个 beat 是一个连续镜头，时长 3-8 秒；' +
      '3) imagePrompt 写给首帧文生图：主体、动作、景别、场景、光线、画风、人物外观一致性，不写字幕/文字/水印；' +
      '4) videoPrompt 写给图生视频：主体动作、镜头运动、光线、景别、画风、人物外观一致性，不写字幕/文字/水印；' +
      '5) 画面必须能承接上一镜头，避免无法拍摄的抽象描述。' +
      styleClause(project, 'script.style') + JSON_RULE,
    user:
      `设定：${JSON.stringify({ setting: project.bible?.setting, genre: project.bible?.genre, logline: project.bible?.logline })}\n\n` +
      `本集：${episode.title}\n大纲：${episode.summary}\n关键事件：${episode.keyEvents.join('；')}\n\n` +
      `故事稿：\n${episode.story}\n\n` +
      `人物：\n${cast || '（按设定集）'}\n\n` +
      `已有场景：\n${sceneBrief || '（可新增，但名称要稳定）'}\n\n` +
      `请写 ${targetBeats} 个 beat。输出 JSON：` +
      '{"beats":[{"title":"","scene":"场景名","characters":["人物名"],"action":"画面动作",' +
      '"dialogue":[{"speaker":"","text":""}],"narration":"可选旁白","imagePrompt":"","videoPrompt":"","durationSec":5}]}',
  }
}

export function charactersPrompt(project: ProjectState, scriptDigest: string): PromptPair {
  return {
    system:
      '你是影视选角与造型指导。把设定集与分镜里出现的人物合并成稳定的人物卡：' +
      '同名合并、别名归档；facePrompt 只写五官与发型等面部特征，不写服装；不要新增未出现的人物。' + JSON_RULE,
    user:
      `设定集人物：\n${JSON.stringify(project.bible?.characters ?? [], null, 2)}\n\n` +
      `分镜里的人物与场景：\n${scriptDigest}\n\n` +
      '输出 JSON：{"characters":[{"name":"","aliases":[""],"role":"","age":"",' +
      '"appearance":"服装与体态","personality":"","facePrompt":"面部特征","voiceHint":"音色建议"}]}',
  }
}

export function scenesPrompt(project: ProjectState, scriptDigest: string): PromptPair {
  const aspect = orientationOf(project.style.aspectRatio)
  return {
    system:
      '你是影视美术指导。根据剧本提取可复用的场景清单，合并同义场景，保持名称稳定。' +
      '每个场景给出适合文生图的中文提示词：地点、时间、光线、材质、氛围、风格，不出现人物特写、不出现文字。' + JSON_RULE,
    user:
      `设定：${project.bible?.setting || ''}；类型：${project.bible?.genre || ''}；画幅：${aspect}\n\n` +
      `各集分镜：\n${scriptDigest}\n\n` +
      '输出 JSON：{"scenes":[{"name":"","description":"","imagePrompt":"","reversePrompt":"同一场景反打机位提示词"}]}（6-20 个）',
  }
}

export function propsPrompt(project: ProjectState, scriptDigest: string): PromptPair {
  return {
    system: '你是影视道具与美术指导。提取会反复出现、需要保持外观一致的道具，合并同义项。' + JSON_RULE,
    user:
      `设定：${project.bible?.setting || ''}\n\n分镜：\n${scriptDigest}\n\n` +
      '输出 JSON：{"props":[{"name":"","description":"外观、材质、尺寸与叙事作用"}]}（0-12 个）',
  }
}

export function buildImagePrompt(project: ProjectState, beat: Beat, scene: SceneCard | undefined, cast: CharacterCard[]): string {
  const actors = beat.characters
    .map(name => cast.find(item => item.name === name || item.aliases.includes(name)))
    .filter((item): item is CharacterCard => Boolean(item))
    .map(item => `${item.name}：${item.appearance || ''}；面部：${item.facePrompt || '按人物卡'}`)
    .join('；')
  return withStyle(
    `${orientationOf(project.style.aspectRatio)}首帧。` +
    `场景：${scene?.description || beat.scene}。` +
    `画面动作：${beat.action}。` +
    `出场人物：${actors || beat.characters.join('、') || '无'}。` +
    '要求：人物长相、服装与人物卡一致，场景结构与场景参考一致，构图适合该画幅。',
    promptPresetValue(project, 'firstFrame.style'),
  )
}

export function buildVideoPrompt(project: ProjectState, beat: Beat): string {
  const base = beat.videoPrompt || beat.action
  return withStyle(
    `${base}。${orientationOf(project.style.aspectRatio)}。`,
    promptPresetValue(project, 'video.style'),
  )
}

export function portraitImagePrompt(project: ProjectState, character: CharacterCard, aspectRatio = project.style.aspectRatio): string {
  return withStyle(
    `${orientationOf(aspectRatio)}角色定妆照，${character.name}，${character.appearance || '外貌按剧情设定'}，` +
    `${character.personality || ''}。`,
    promptPresetValue(project, 'portrait.style'),
  )
}

export function sceneImagePrompt(project: ProjectState, scene: SceneCard, aspectRatio = project.style.aspectRatio): string {
  return withStyle(
    `${orientationOf(aspectRatio)}场景参考图，${scene.name}，${scene.description || ''}。`,
    promptPresetValue(project, 'scene.style'),
  )
}

export function beatSpeechText(beat: Beat): string {
  const parts: string[] = []
  if (beat.narration) parts.push(beat.narration)
  for (const line of beat.dialogue) {
    if (line.text) parts.push(line.speaker ? `${line.speaker}：${line.text}` : line.text)
  }
  return parts.join('\n').trim()
}

export function imageSizeFor(aspectRatio: string): string {
  const value = aspectRatio || '9:16'
  if (value === '16:9') return '1536x1024'
  if (value === '1:1') return '1024x1024'
  if (value === '4:3') return '1365x1024'
  if (value === '3:4') return '1024x1365'
  if (value === '4:5') return '1024x1280'
  if (value === '21:9') return '1792x768'
  return '1024x1536'
}

export function orientationOf(aspectRatio: string): string {
  const value = (aspectRatio || '9:16').trim()
  if (value === '16:9') return '横屏 16:9'
  if (value === '1:1') return '方形 1:1'
  if (value === '4:3') return '横屏 4:3'
  if (value === '3:4') return '竖屏 3:4'
  if (value === '4:5') return '竖屏 4:5'
  if (value === '21:9') return '宽银幕 21:9'
  return '竖屏 9:16'
}
