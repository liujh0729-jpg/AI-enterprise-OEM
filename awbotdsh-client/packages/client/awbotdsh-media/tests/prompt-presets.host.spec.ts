import { describe, expect, it } from 'vitest'
import {
  promptPresetPayload,
  promptPresetValue,
  resetPromptPreset,
  savePromptPreset,
} from '../src/story/prompt-presets.ts'
import { buildImagePrompt, buildVideoPrompt, portraitImagePrompt, sceneImagePrompt, storyPrompt } from '../src/prompts.ts'
import { defaultProjectStages, type Beat, type ProjectState, type SceneCard } from '../src/types.ts'

function project(prompts: Record<string, string> = {}): ProjectState {
  return {
    version: 2,
    schemaVersion: 1,
    id: 'p1',
    title: '测试项目',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    sourceFile: 'source.txt',
    sourceChars: 0,
    style: { aspectRatio: '9:16', targetEpisodes: 1, targetBeats: 1, genre: '', tone: '' },
    stages: defaultProjectStages(),
    bible: null,
    chapters: [],
    characters: [],
    scenes: [],
    props: [],
    episodes: [],
    prompts,
  }
}

function beat(): Beat {
  return {
    index: 1,
    title: '开场',
    scene: '街道',
    characters: ['阿青'],
    action: '阿青回头',
    dialogue: [],
    narration: '',
    imagePrompt: '',
    videoPrompt: '',
    durationSec: 5,
  }
}

describe('提示词预设', () => {
  it('默认返回内置文本，不标记覆盖', () => {
    const payload = promptPresetPayload(project())
    expect(payload.items).toHaveLength(6)
    expect(payload.items.every(item => item.value === item.default)).toBe(true)
    expect(payload.items.every(item => !item.isOverridden)).toBe(true)
  })

  it('保存后进入生成链路，恢复默认后回到内置文本', () => {
    const model = project()
    expect(savePromptPreset(model, 'firstFrame.style', '冷色霓虹，低机位')).toBe(true)
    expect(promptPresetValue(model, 'firstFrame.style')).toBe('冷色霓虹，低机位')

    const item = promptPresetPayload(model).items.find(entry => entry.key === 'firstFrame.style')
    expect(item?.isOverridden).toBe(true)
    expect(item?.value).toBe('冷色霓虹，低机位')

    const scene: SceneCard = { name: '街道', description: '雨夜', imagePrompt: '', reversePrompt: '' }
    expect(buildImagePrompt(model, beat(), scene, [])).toContain('冷色霓虹，低机位')

    savePromptPreset(model, 'portrait.style', '棚拍冷调')
    expect(portraitImagePrompt(model, { name: '阿青', aliases: [], role: '', age: '', appearance: '', personality: '', facePrompt: '', portraitPrompt: '', voiceHint: '' })).toContain('棚拍冷调')

    savePromptPreset(model, 'scene.style', '雨夜霓虹')
    expect(sceneImagePrompt(model, scene)).toContain('雨夜霓虹')

    savePromptPreset(model, 'story.style', '悬疑压迫感')
    expect(storyPrompt(model, { index: 1, title: '开场', summary: '雨夜', keyEvents: [], hook: '回头' }, '').system).toContain('悬疑压迫感')

    savePromptPreset(model, 'video.style', '手持跟拍')
    expect(buildVideoPrompt(model, beat())).toContain('手持跟拍')

    expect(resetPromptPreset(model, 'firstFrame.style')).toBe(true)
    expect(promptPresetValue(model, 'firstFrame.style')).toContain('电影感首帧')
    expect(buildImagePrompt(model, beat(), scene, [])).not.toContain('冷色霓虹')
  })

  it('拒绝未知 key 和空文本', () => {
    const model = project()
    expect(() => savePromptPreset(model, 'unknown', 'x')).toThrow('未知提示词预设')
    expect(() => savePromptPreset(model, 'story.style', '   ')).toThrow('不能为空')
    expect(() => resetPromptPreset(model, 'unknown')).toThrow('未知提示词预设')
  })
})
