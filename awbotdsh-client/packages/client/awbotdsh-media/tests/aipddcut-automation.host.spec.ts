import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AUTOMATION_TEMPLATES,
  aspectSize,
  automationPhaseLabel,
  buildAutomationDraft,
  buildPlanPrompt,
  createAutomationRecord,
  listAutomationRecords,
  listRecentAutomationRecords,
  loadAutomationRecord,
  newAutomationId,
  normalizeAutomationInput,
  normalizePlan,
  openAutomationEditor,
  planAutomation,
  previewFileOf,
  previewSkipReason,
  renderAutomationPreview,
  replanSegment,
  resumeAutomation,
  safeAutomationId,
  saveAutomationRecord,
  templateById,
  type AutomationAsset,
  type BuildAutomationResult,
} from '../src/tools/aipddcut/automation.js'
import type { AutomationPlan, AutomationRecord } from '../src/tools/aipddcut/automation-types.js'
import { checkRawPlan } from '../src/tools/aipddcut/plan-check.js'
import type { LlmRunner } from '../src/llm.js'
import { CreationService } from '../src/service.ts'
import { AipddCutService } from '../src/app/aipddcut-service.js'
import { defaultSettings } from '../src/settings.ts'
import type { DramaSettings } from '../src/types.js'
import type { InstalledDraft, SaveDraftResult } from '../src/tools/aipddcut/types.js'
import { detectEditor, detectEditors, editorCandidates, macAppBundle } from '../src/tools/aipddcut/editor.js'

const cleanup: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()?.()
})

function textOnlyInput(overrides: Record<string, unknown> = {}) {
  return normalizeAutomationInput({ brief: '测试主题', aspect: '16:9', targetDurationSec: 10, ...overrides })
}

describe('AI 剪映自动化：输入与分镜', () => {
  it('画幅映射与未知值回退', () => {
    expect(aspectSize('16:9')).toEqual([1920, 1080])
    expect(aspectSize('9:16')).toEqual([1080, 1920])
    expect(aspectSize('weird')).toEqual([1080, 1920])
  })

  it('拒绝相对素材路径并规整字段', () => {
    expect(() => normalizeAutomationInput({ brief: 'x', mediaPaths: ['relative.mp4'] })).toThrow(/绝对路径/)
    const input = normalizeAutomationInput({ brief: 'x', targetDurationSec: 9999, style: 'montage', editor: 'capcut' })
    expect(input.targetDurationSec).toBe(1800)
    expect(input.style).toBe('montage')
    expect(input.editor).toBe('capcut')
    expect(input.aspect).toBe('9:16')
  })

  it('把分镜分配到本机素材并按视频时长收敛', () => {
    const input = textOnlyInput()
    const assets: AutomationAsset[] = [
      { path: '/tmp/a.mp4', name: 'a.mp4', kind: 'video', durationMs: 2000 },
      { path: '/tmp/b.jpg', name: 'b.jpg', kind: 'image', durationMs: 0 },
    ]
    const plan = normalizePlan({
      title: '成片',
      segments: [
        { narration: '第一段口播', durationSec: 5 },
        { narration: '第二段口播', caption: '短字幕', durationSec: 3 },
      ],
    }, input, assets)
    expect(plan.width).toBe(1920)
    expect(plan.segments.every(segment => segment.kind === 'visual')).toBe(true)
    expect(plan.segments[0]?.assetPath).toBe('/tmp/a.mp4')
    expect(plan.segments[0]?.durationMs).toBe(2000)
    expect(plan.segments[1]?.assetPath).toBe('/tmp/b.jpg')
    expect(plan.segments[1]?.durationMs).toBe(3000)
    expect(plan.segments[0]?.caption).toBe('第一段口播')
    expect(plan.totalDurationMs).toBe(5000)
  })

  it('没有素材时生成纯文字方案', () => {
    const plan = normalizePlan({ segments: [{ narration: '只有文字', durationSec: 2 }] }, textOnlyInput(), [])
    expect(plan.segments[0]?.kind).toBe('text')
    expect(plan.segments[0]?.assetPath).toBe('')
    expect(plan.warnings.join('')).toContain('纯文字')
  })

  it('空分镜报错，提示包含主题与素材', () => {
    expect(() => normalizePlan({ segments: [] }, textOnlyInput(), [])).toThrow(/没有返回分镜/)
    const prompt = buildPlanPrompt(textOnlyInput(), [])
    expect(prompt.system).toContain('JSON')
    expect(prompt.user).toContain('测试主题')
    expect(prompt.user).toContain('没有提供本机素材')
  })
})

describe('AI 剪映自动化：编辑器探测', () => {
  it('环境变量优先于平台路径', () => {
    const previous = process.env.JIANYING_PATH
    process.env.JIANYING_PATH = '/custom/JianyingPro.app'
    try {
      expect(editorCandidates('jianying')[0]).toBe('/custom/JianyingPro.app')
    } finally {
      if (previous === undefined) delete process.env.JIANYING_PATH
      else process.env.JIANYING_PATH = previous
    }
  })

  it('从可执行路径还原 .app 包', () => {
    expect(macAppBundle('/Applications/JianyingPro.app/Contents/MacOS/JianyingPro')).toBe('/Applications/JianyingPro.app')
    expect(macAppBundle('/Applications/CapCut.app')).toBe('/Applications/CapCut.app')
  })
})

describe('AI 剪映自动化：任务记录', () => {
  it('拒绝越界 id，并能读写记录与预览', async () => {
    expect(() => safeAutomationId('../evil')).toThrow(/无效/)
    const home = await mkdtemp(join(tmpdir(), 'vcauto-'))
    const previous = process.env.DSH_HOME
    process.env.DSH_HOME = home
    cleanup.push(async () => {
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
      await rm(home, { recursive: true, force: true })
    })
    const id = newAutomationId()
    const input = textOnlyInput()
    const record = createAutomationRecord(id, input)
    await saveAutomationRecord(record)
    expect((await loadAutomationRecord(id)).id).toBe(id)
    expect((await listAutomationRecords()).map(item => item.id)).toContain(id)
    const root = join(home, 'awbotdsh-media', 'aipddcut-automation')
    const preview = join(root, id, 'preview.mp4')
    await mkdir(dirname(preview), { recursive: true })
    await writeFile(preview, 'preview')
    record.previewPath = preview
    await saveAutomationRecord(record)
    expect(await previewFileOf(id)).toBe(preview)
  })
})

describe('AI 剪映自动化：取消运行中的任务', () => {
  /** Write one record carrying (or omitting) the backend job id. */
  async function recordWithJob(jobId: string): Promise<string> {
    const id = newAutomationId()
    const record = createAutomationRecord(id, textOnlyInput()) as AutomationRecord & { jobId?: string }
    if (jobId) record.jobId = jobId
    await saveAutomationRecord(record)
    return id
  }

  function serviceWith(jobs: unknown): CreationService {
    const service = Object.create(CreationService.prototype) as CreationService
    const target = service as unknown as { jobs: unknown; settings: DramaSettings }
    target.jobs = jobs
    target.settings = { ...defaultSettings() }
    return service
  }

  it('停止关联 job 并把记录标记为已取消', async () => {
    await scratchHome('vcauto-cancel-')
    const id = await recordWithJob('job_1')
    const kill = vi.fn(() => 'requested' as const)
    const service = serviceWith({ get: () => ({ id: 'job_1', status: 'running' }), kill, list: () => [] })
    const result = await service.cancelAipddCutAutomation(id)
    expect(kill).toHaveBeenCalledWith('job_1', undefined, '用户取消')
    expect(result.cancel).toBe('requested')
    expect((result.automation as AutomationRecord).status).toBe('cancelled')
    const saved = await loadAutomationRecord(id) as AutomationRecord & { jobId?: string }
    expect(saved.status).toBe('cancelled')
    expect(saved.error).toBe('任务已取消')
    expect(saved.jobId).toBe('job_1')
  })

  it('没有关联 job 或宿主没有任务服务时给出明确错误', async () => {
    await scratchHome('vcauto-cancel-')
    const orphan = await recordWithJob('')
    await expect(serviceWith({ kill: vi.fn(), get: () => ({ status: 'running' }) }).cancelAipddCutAutomation(orphan))
      .rejects.toThrow(/没有关联的后台任务/)
    const linked = await recordWithJob('job_2')
    await expect(serviceWith(null).cancelAipddCutAutomation(linked)).rejects.toThrow(/后台任务不可用/)
  })

  it('job 已结束或已丢失时不再伪装取消成功', async () => {
    await scratchHome('vcauto-cancel-')
    const finished = await recordWithJob('job_3')
    const kill = vi.fn(() => 'already-finished' as const)
    await expect(serviceWith({ get: () => ({ status: 'completed' }), kill, list: () => [] }).cancelAipddCutAutomation(finished))
      .rejects.toThrow(/无法再次取消/)
    expect(kill).not.toHaveBeenCalled()
    const missing = await recordWithJob('job_4')
    const failing = () => { throw new Error('unknown job') }
    await expect(serviceWith({ get: failing, kill, list: () => [] }).cancelAipddCutAutomation(missing))
      .rejects.toThrow(/已不存在/)
  })

  it('批量出片逐条启动并过滤空主题，单条失败如实抛出', async () => {
    await scratchHome('vcauto-batch-')
    const started: string[] = []
    const fake = {
      batchAipddCutAutomation: (body: Record<string, unknown>) => AipddCutService.prototype.batchAipddCutAutomation.call(fake, body),
      async startAipddCutAutomation(body: Record<string, unknown>) {
        const brief = String(body.brief)
        started.push(brief)
        if (brief === '第二条') throw new Error('模型失败')
        return { automationId: `vcauto-${brief}` }
      },
    }
    const service = Object.create(CreationService.prototype) as CreationService
    Object.assign(service as unknown as Record<string, unknown>, { aipddcutCache: fake })
    await expect(service.batchAipddCutAutomation({ briefs: ['第一条', '  ', '第二条', '第三条'], templateId: 'ad-30s' }))
      .rejects.toThrow(/模型失败/)
    expect(started).toEqual(['第一条', '第二条'])
  })

  it('批量出片没有有效主题时直接报错', async () => {
    const service = Object.create(CreationService.prototype) as CreationService
    await expect(service.batchAipddCutAutomation({ briefs: ['', '  '] })).rejects.toThrow(/至少需要一个主题/)
  })
})

describe('AI 剪映自动化：输入边界', () => {
  it('主题为空或只有空白时拒绝', () => {
    expect(() => normalizeAutomationInput({})).toThrow(/请填写主题/)
    expect(() => normalizeAutomationInput({ brief: '   ' })).toThrow(/请填写主题/)
    expect(() => normalizeAutomationInput({ brief: 42 })).not.toThrow()
  })

  it('目标时长收敛在 5–1800 秒，非法值给出明确错误', () => {
    expect(normalizeAutomationInput({ brief: 'x', targetDurationSec: 2 }).targetDurationSec).toBe(5)
    expect(normalizeAutomationInput({ brief: 'x', targetDurationSec: 12.6 }).targetDurationSec).toBe(13)
    expect(() => normalizeAutomationInput({ brief: 'x', targetDurationSec: -5 })).toThrow(/目标时长「-5」无效/)
    expect(() => normalizeAutomationInput({ brief: 'x', targetDurationSec: 'abc' })).toThrow(/目标时长「abc」无效/)
    expect(normalizeAutomationInput({ brief: 'x' }).targetDurationSec).toBe(30)
  })

  it('素材去重、支持换行文本并限制条数', () => {
    const duplicated = normalizeAutomationInput({
      brief: 'x',
      mediaPaths: ['/abs/a.mp4', '/abs/a.mp4', '  ', '/abs/b.jpg'],
    })
    expect(duplicated.mediaPaths).toEqual(['/abs/a.mp4', '/abs/b.jpg'])
    const lines = normalizeAutomationInput({ brief: 'x', mediaPaths: '/abs/a.mp4\r\n/abs/b.jpg\n' })
    expect(lines.mediaPaths).toEqual(['/abs/a.mp4', '/abs/b.jpg'])
    const many = Array.from({ length: 130 }, (_, index) => `/abs/clip-${index}.mp4`)
    expect(normalizeAutomationInput({ brief: 'x', mediaPaths: many }).mediaPaths).toHaveLength(100)
    expect(() => normalizeAutomationInput({ brief: 'x', mediaPaths: '/abs/a.mp4\nrelative.mp4' })).toThrow(/绝对路径/)
  })

  it('未知风格与未知模板给出明确错误，编辑器/格式回退到默认', () => {
    expect(() => normalizeAutomationInput({ brief: 'x', style: 'vlog' })).toThrow(/未知风格「vlog」/)
    expect(() => normalizeAutomationInput({ brief: 'x', templateId: 'no-such-template' })).toThrow(/未知模板「no-such-template」/)
    const input = normalizeAutomationInput({ brief: 'x', profile: 'premiere', editor: 'premiere' })
    expect(input.style).toBe('voiceover')
    expect(input.profile).toBe('jianying_pro_10')
    expect(input.editor).toBe('auto')
    expect(input.templateId).toBe('')
    expect(input.overwrite).toBe(false)
    expect(input.generatePreview).toBe(true)
    expect(input.openEditor).toBe(false)
    const explicit = normalizeAutomationInput({ brief: 'x', overwrite: true, generatePreview: false, openEditor: true })
    expect([explicit.overwrite, explicit.generatePreview, explicit.openEditor]).toEqual([true, false, true])
  })

  it('画幅先看入参、再继承创作设置、最后回退 9:16', () => {
    expect(normalizeAutomationInput({ brief: 'x', aspect: '4:3' }, { aspectRatio: '16:9' }).aspect).toBe('4:3')
    expect(normalizeAutomationInput({ brief: 'x', aspect: 'weird' }, { aspectRatio: '4:3' }).aspect).toBe('4:3')
    expect(normalizeAutomationInput({ brief: 'x' }, { aspectRatio: 'weird' }).aspect).toBe('9:16')
  })
})

describe('AI 剪映自动化：预览降级', () => {
  /** Plan with one local video segment, so a preview is attempted. */
  function visualPlan() {
    const input = textOnlyInput({ mediaPaths: ['/abs/clip.mp4'] })
    const assets: AutomationAsset[] = [{ path: '/abs/clip.mp4', name: 'clip.mp4', kind: 'video', durationMs: 4000 }]
    return normalizePlan({ segments: [{ narration: '第一段', durationSec: 2 }] }, input, assets)
  }

  it('没有素材时跳过预览并给出原因', async () => {
    const dir = await scratchDir('vcauto-preview-')
    const plan = normalizePlan({ segments: [{ narration: '只有文字', durationSec: 2 }] }, textOnlyInput(), [])
    expect(previewSkipReason(plan)).toBe('没有可预览的图片/视频素材')
    expect(await renderAutomationPreview(plan, dir, new AbortController().signal))
      .toEqual({ path: '', skipped: '没有可预览的图片/视频素材', warnings: [], width: 0, height: 0, durationSec: 0 })
  })

  it('本机没有 ffmpeg 时降级为跳过，不抛异常', async () => {
    const dir = await scratchDir('vcauto-preview-')
    const previous = process.env.FFMPEG_PATH
    process.env.FFMPEG_PATH = join(dir, 'no-such-dir', 'ffmpeg')
    cleanup.push(async () => {
      if (previous === undefined) delete process.env.FFMPEG_PATH
      else process.env.FFMPEG_PATH = previous
    })
    const plan = visualPlan()
    expect(previewSkipReason(plan)).toBeNull()
    const result = await renderAutomationPreview(plan, join(dir, 'out'), new AbortController().signal)
    expect(result.path).toBe('')
    expect(result.skipped).toContain('没有可用的 ffmpeg')
    expect(result.warnings).toEqual([])
  })
})

describe('AI 剪映自动化：编辑器探测失败', () => {
  it('没有安装路径命中时返回空结果', () => {
    expect(detectEditor('jianying', () => false)).toBeUndefined()
    expect(detectEditors(() => false)).toEqual([])
  })

  it('环境变量指定的路径优先被探测到', () => {
    const previous = process.env.JIANYING_PATH
    process.env.JIANYING_PATH = '/probe/JianyingPro.app'
    cleanup.push(async () => {
      if (previous === undefined) delete process.env.JIANYING_PATH
      else process.env.JIANYING_PATH = previous
    })
    expect(detectEditor('jianying', path => path === '/probe/JianyingPro.app'))
      .toEqual({ id: 'jianying', name: '剪映专业版', path: '/probe/JianyingPro.app' })
  })

  it('auto 且一台编辑器都没装时给出安装提示', async () => {
    await expect(openAutomationEditor('auto', () => [])).rejects.toThrow(/没有找到剪映\/CapCut/)
  })
})

describe('AI 剪映自动化：记录读取加固', () => {
  const legacy = {
    status: 'done',
    phase: 'done',
    createdAt: '2024-01-01T00:00:00.000Z',
  }

  it('不存在的任务给出明确错误', async () => {
    await scratchHome('vcauto-record-')
    await expect(loadAutomationRecord('missing001')).rejects.toThrow(/不存在/)
  })

  it('旧记录缺少后加字段时补齐默认值', async () => {
    const home = await scratchHome('vcauto-record-')
    const id = newAutomationId()
    const root = join(home, 'awbotdsh-media', 'aipddcut-automation')
    await mkdir(root, { recursive: true })
    await writeFile(join(root, `${id}.json`), JSON.stringify({ id, ...legacy, input: textOnlyInput() }))
    const record = await loadAutomationRecord(id)
    expect(record.previewPath).toBe('')
    expect(record.installError).toBe('')
    expect(record.warnings).toEqual([])
    expect(record.progress).toEqual({ done: 0, total: 4, label: '' })
    expect(record.updatedAt).toBe(legacy.createdAt)
    await expect(previewFileOf(id)).rejects.toThrow(/还没有预览视频/)
  })

  it('id 不一致或状态非法时拒绝读取', async () => {
    const home = await scratchHome('vcauto-record-')
    const root = join(home, 'awbotdsh-media', 'aipddcut-automation')
    await mkdir(root, { recursive: true })
    const mismatch = newAutomationId()
    await writeFile(join(root, `${mismatch}.json`), JSON.stringify({ id: 'other-id', ...legacy, input: textOnlyInput() }))
    await expect(loadAutomationRecord(mismatch)).rejects.toThrow(/记录无效/)
    const broken = newAutomationId()
    await writeFile(join(root, `${broken}.json`), JSON.stringify({ id: broken, ...legacy, status: 'weird', input: textOnlyInput() }))
    await expect(loadAutomationRecord(broken)).rejects.toThrow(/状态无效/)
  })

  it('预览路径越界时拒绝读取', async () => {
    const home = await scratchHome('vcauto-record-')
    const id = newAutomationId()
    const outside = join(home, 'outside.mp4')
    await writeFile(outside, 'preview')
    const record = { ...createAutomationRecord(id, textOnlyInput()), previewPath: outside }
    await saveAutomationRecord(record)
    await expect(previewFileOf(id)).rejects.toThrow(/越界/)
  })
})

describe('AI 剪映自动化：内置模板', () => {
  it('内置 4 个模板，镜头数/时长/风格/建议素材齐全', () => {
    expect(AUTOMATION_TEMPLATES.map(template => template.id)).toEqual(['ad-30s', 'product-oral', 'drama-teaser', 'image-mix'])
    for (const template of AUTOMATION_TEMPLATES) {
      expect(template.name.length).toBeGreaterThan(0)
      expect(template.shotCount).toBeGreaterThan(0)
      expect(template.targetDurationSec).toBeGreaterThan(0)
      expect(['voiceover', 'montage', 'storyboard']).toContain(template.style)
      expect(template.mediaKinds.length).toBeGreaterThan(0)
      expect(template.mediaHint.length).toBeGreaterThan(0)
      expect(template.aspect).toMatch(/^\d+:\d+$/)
      expect(template.structure.length).toBeGreaterThan(0)
    }
    expect(templateById('ad-30s')?.name).toBe('广告 30 秒')
    expect(templateById(' product-oral ')?.shotCount).toBe(5)
    // 精选模板仍然可用，避免破坏已有面板入口。
    expect(templateById('store-tuangou')?.name).toBe('门店团购引流')
    expect(templateById('')).toBeUndefined()
    expect(templateById('no-such-template')).toBeUndefined()
  })

  it('选择模板时自动带出画幅、风格、时长与镜头数提示', () => {
    const input = normalizeAutomationInput({ brief: '卖保温杯', templateId: 'ad-30s' })
    expect(input.templateId).toBe('ad-30s')
    expect(input.aspect).toBe('9:16')
    expect(input.style).toBe('montage')
    expect(input.targetDurationSec).toBe(30)
    const prompt = buildPlanPrompt(input, [])
    expect(prompt.system).toContain('广告 30 秒')
    expect(prompt.system).toContain('建议镜头数：约 8 段')
    expect(prompt.system).toContain('建议素材')

    const teaser = normalizeAutomationInput({ brief: '短剧预告', templateId: 'drama-teaser' })
    expect(teaser.style).toBe('montage')
    expect(teaser.targetDurationSec).toBe(20)
    const plan = normalizePlan({ segments: [{ narration: '冲突开场', durationSec: 2 }] }, teaser, [])
    expect(plan.template).toEqual({ id: 'drama-teaser', name: '短剧预告' })
  })

  it('未知模板 id 的提示列出可用模板', () => {
    expect(() => normalizeAutomationInput({ brief: 'x', templateId: 'ghost' }))
      .toThrow(/未知模板「ghost」；可用模板：ad-30s/)
  })
})

describe('AI 剪映自动化：记录字段与最近记录', () => {
  it('创建记录时写入模板/标题/阶段中文名', () => {
    const input = normalizeAutomationInput({ brief: '产品介绍', title: '保温杯', templateId: 'product-oral' })
    const record = createAutomationRecord(newAutomationId(), input)
    expect(record.templateId).toBe('product-oral')
    expect(record.title).toBe('保温杯')
    expect(record.phaseLabel).toBe('规划分镜')
    expect(automationPhaseLabel('preview')).toBe('渲染预览')
  })

  it('保存时回填预览宽高/时长，旧记录读取补齐默认值', async () => {
    await scratchHome('vcauto-meta-')
    const id = newAutomationId()
    const input = textOnlyInput()
    const plan = normalizePlan({ title: '成片标题', segments: [{ narration: '第一段', durationSec: 4 }] }, input, [])
    const record = createAutomationRecord(id, input)
    Object.assign(record, { plan, previewPath: join('preview', 'preview.mp4'), phase: 'done' })
    await saveAutomationRecord(record)
    const loaded = await loadAutomationRecord(id)
    expect(loaded.title).toBe('成片标题')
    expect(loaded.phaseLabel).toBe('完成')
    expect(loaded.previewWidth).toBe(plan.width)
    expect(loaded.previewHeight).toBe(plan.height)
    expect(loaded.previewDurationSec).toBeCloseTo(plan.totalDurationMs / 1000, 2)
    // 没有预览时不应凭空写入预览字段。
    const dry = createAutomationRecord(newAutomationId(), input)
    await saveAutomationRecord(dry)
    expect((await loadAutomationRecord(dry.id)).previewWidth).toBeUndefined()
  })

  it('最近记录按 updatedAt 倒序并限制条数', async () => {
    await scratchHome('vcauto-recent-')
    const ids = [newAutomationId(), newAutomationId(), newAutomationId()]
    for (const [index, id] of ids.entries()) {
      const record = createAutomationRecord(id, textOnlyInput())
      Object.assign(record, {
        createdAt: `2024-01-0${index + 1}T00:00:00.000Z`,
        updatedAt: `2024-01-0${index + 1}T01:00:00.000Z`,
      })
      await saveAutomationRecord(record)
    }
    const recent = await listRecentAutomationRecords(2)
    expect(recent.map(item => item.id)).toEqual([ids[2], ids[1]])
    expect((await listRecentAutomationRecords()).length).toBe(3)
  })
})

describe('AI 剪映自动化：断点恢复', () => {
  function fakeLlm(plan: unknown): LlmRunner {
    return {
      selection: () => ({ provider: 'test', model: 'test-model' }),
      complete: async () => JSON.stringify(plan),
      json: async () => plan,
    } as unknown as LlmRunner
  }

  function planOf(segments: Array<Record<string, unknown>> = [{ narration: '继续', durationSec: 2 }]): AutomationPlan {
    return normalizePlan({ title: '恢复草稿', segments }, textOnlyInput({ generatePreview: false }), [])
  }

  function draftResult(draftDir: string, installed: InstalledDraft | null = null): BuildAutomationResult {
    const draft: SaveDraftResult = {
      projectId: 'proj-resume',
      name: '恢复草稿',
      profile: 'jianying_pro_10',
      draftDir,
      durationUs: 2_000_000,
      itemCount: 1,
      assetCount: 0,
      editors: [],
      installed,
      installError: null,
    }
    return { projectId: draft.projectId, draft, warnings: ['草稿提示'] }
  }

  const installed: InstalledDraft = {
    editor: { id: 'jianying', name: '剪映专业版', draftDir: '/editor/drafts', profiles: ['jianying_pro_10'], exists: true },
    draftDir: '/editor/drafts/恢复草稿',
    name: '恢复草稿',
  }

  it('从失败的分镜规划继续：重新规划并生成草稿', async () => {
    await scratchHome('vcauto-resume-')
    const id = newAutomationId()
    const record = createAutomationRecord(id, textOnlyInput({ generatePreview: false }))
    Object.assign(record, { status: 'failed', phase: 'failed', error: '模型中断', warnings: ['旧警告'] })
    await saveAutomationRecord(record)
    const build = vi.fn(async () => draftResult('/drafts/恢复草稿', installed))
    const result = await resumeAutomation(id, { llm: fakeLlm({ segments: [{ narration: '继续', durationSec: 2 }] }), build })
    expect(build).toHaveBeenCalledTimes(1)
    expect(result.ran).toEqual(['plan', 'draft'])
    expect(result.skipped).toEqual(['preview', 'launch'])
    expect(result.record.status).toBe('done')
    expect(result.record.error).toBe('')
    expect(result.record.projectId).toBe('proj-resume')
    expect(result.record.warnings).toContain('旧警告')
    expect(result.record.warnings).toContain('草稿提示')
    expect(result.record.installed?.draftDir).toBe('/editor/drafts/恢复草稿')
    const saved = await loadAutomationRecord(id)
    expect(saved.status).toBe('done')
    expect(saved.phaseLabel).toBe('完成')
  })

  it('草稿已生成时不重新生成，只继续安装/预览', async () => {
    await scratchHome('vcauto-resume-')
    const id = newAutomationId()
    const record = createAutomationRecord(id, textOnlyInput({ generatePreview: false, install: true }))
    Object.assign(record, {
      status: 'failed',
      phase: 'assembling',
      error: '安装失败',
      plan: planOf(),
      projectId: 'proj-resume',
      draftDir: '/drafts/恢复草稿',
      installed: null,
      installError: '没有找到本机剪映',
    })
    await saveAutomationRecord(record)
    const build = vi.fn(async () => draftResult('/drafts/恢复草稿'))
    const install = vi.fn(async () => installed)
    const result = await resumeAutomation(id, { build, install })
    expect(build).not.toHaveBeenCalled()
    expect(install).toHaveBeenCalledWith('/drafts/恢复草稿', { editor: 'auto', overwrite: false, profile: 'jianying_pro_10' })
    expect(result.ran).toEqual(['install'])
    expect(result.skipped).toEqual(['plan', 'draft', 'preview', 'launch'])
    expect(result.record.status).toBe('done')
    expect(result.record.installed?.draftDir).toBe('/editor/drafts/恢复草稿')
    expect(result.record.installError).toBe('')
  })

  it('全部产物已存在时拒绝重复恢复，运行中/已完成的记录也拒绝', async () => {
    await scratchHome('vcauto-resume-')
    const complete = createAutomationRecord(newAutomationId(), textOnlyInput({ generatePreview: false }))
    Object.assign(complete, {
      status: 'failed',
      phase: 'failed',
      plan: planOf(),
      projectId: 'proj-resume',
      draftDir: '/drafts/恢复草稿',
      installed,
      warnings: ['保留的警告'],
      error: '打开编辑器失败',
    })
    await saveAutomationRecord(complete)
    await expect(resumeAutomation(complete.id)).rejects.toThrow(/没有未完成的步骤/)
    expect((await loadAutomationRecord(complete.id)).warnings).toContain('保留的警告')

    const running = createAutomationRecord(newAutomationId(), textOnlyInput())
    await saveAutomationRecord(running)
    await expect(resumeAutomation(running.id)).rejects.toThrow(/仍在运行/)

    const done = createAutomationRecord(newAutomationId(), textOnlyInput())
    Object.assign(done, { status: 'done', phase: 'done' })
    await saveAutomationRecord(done)
    await expect(resumeAutomation(done.id)).rejects.toThrow(/已完成，无需恢复/)
  })

  it('缺少方案又没有文本模型时明确报错，失败仍写回记录', async () => {
    await scratchHome('vcauto-resume-')
    const id = newAutomationId()
    const record = createAutomationRecord(id, textOnlyInput({ generatePreview: false }))
    Object.assign(record, { status: 'failed', phase: 'failed', error: '模型中断', warnings: ['旧警告'] })
    await saveAutomationRecord(record)
    await expect(resumeAutomation(id)).rejects.toThrow(/还没有分镜方案/)
    const saved = await loadAutomationRecord(id)
    expect(saved.status).toBe('failed')
    expect(saved.error).toBe('模型中断')
    expect(saved.warnings).toContain('旧警告')

    const failing = vi.fn(async () => { throw new Error('草稿生成失败') })
    await expect(resumeAutomation(id, {
      llm: fakeLlm({ segments: [{ narration: '继续', durationSec: 2 }] }),
      build: failing,
    })).rejects.toThrow(/草稿生成失败/)
    const failed = await loadAutomationRecord(id)
    expect(failed.status).toBe('failed')
    expect(failed.phaseLabel).toBe('失败')
    expect(failed.error).toBe('草稿生成失败')
    expect(failed.warnings).toContain('旧警告')
  })
})

describe('AI 剪映自动化：取消传播与 job 单一真相', () => {
  it('构建前已取消时不再生成项目与草稿', async () => {
    const home = await scratchHome('vcauto-cancel-build-')
    const input = textOnlyInput({ generatePreview: false, install: false })
    const plan = normalizePlan({ title: '取消片', segments: [{ narration: '第一段', durationSec: 2 }] }, input, [])
    const controller = new AbortController()
    controller.abort()
    await expect(buildAutomationDraft(plan, input, controller.signal)).rejects.toThrow()
    // 存储根下没有留下项目或草稿目录。
    expect(await readdir(join(home, 'awbotdsh-aipddcut')).catch(() => [])).toEqual([])
  })

  it('取消后的恢复不再规划/重建/预览/拉起，记录落 cancelled 且已提交产物保留', async () => {
    await scratchHome('vcauto-cancel-resume-')
    const id = newAutomationId()
    const input = textOnlyInput({ generatePreview: true, openEditor: true })
    const plan = normalizePlan({ title: '取消片', segments: [{ narration: '第一段', durationSec: 2 }] }, input, [])
    const installed: InstalledDraft = {
      editor: { id: 'jianying', name: '剪映专业版', draftDir: '/editor/drafts', profiles: ['jianying_pro_10'], exists: true },
      draftDir: '/editor/drafts/取消片',
      name: '取消片',
    }
    const record = createAutomationRecord(id, input)
    Object.assign(record, {
      status: 'failed',
      phase: 'failed',
      error: '预览中断',
      plan,
      projectId: 'proj-cancel',
      draftDir: '/drafts/取消片',
      installed,
    })
    await saveAutomationRecord(record)
    const build = vi.fn(async () => { throw new Error('不应重建草稿') })
    const install = vi.fn(async () => installed)
    const preview = vi.fn(async () => ({ path: '', skipped: null, warnings: [], width: 0, height: 0, durationSec: 0 }))
    // 该用例断言取消后 `launch` 从未被调用，返回体不参与判定；只按真实签名声明桩。
    const launch = vi.fn(async () => installed.editor) as unknown as typeof openAutomationEditor
    const controller = new AbortController()
    controller.abort()
    await expect(resumeAutomation(id, {
      signal: controller.signal,
      build,
      install,
      preview,
      launch,
    })).rejects.toThrow()
    expect(build).not.toHaveBeenCalled()
    expect(install).not.toHaveBeenCalled()
    expect(preview).not.toHaveBeenCalled()
    expect(launch).not.toHaveBeenCalled()
    const saved = await loadAutomationRecord(id)
    expect(saved.status).toBe('cancelled')
    expect(saved.phase).toBe('cancelled')
    expect(saved.error).toBe('任务已取消')
    // 已提交的步骤仍在记录里：再次恢复只补未完成的部分，不重复生成。
    expect(saved.plan).toEqual(plan)
    expect(saved.projectId).toBe('proj-cancel')
    expect(saved.draftDir).toBe('/drafts/取消片')
    expect(saved.installed?.draftDir).toBe('/editor/drafts/取消片')
  })

  it('取消后已提交的草稿与预览让恢复只剩未完成步骤', async () => {
    await scratchHome('vcauto-cancel-skip-')
    const id = newAutomationId()
    const input = textOnlyInput({ generatePreview: true, openEditor: false, install: false })
    const plan = normalizePlan({ title: '取消片', segments: [{ narration: '第一段', durationSec: 2 }] }, input, [])
    const record = createAutomationRecord(id, input)
    Object.assign(record, {
      status: 'cancelled',
      phase: 'cancelled',
      plan,
      projectId: 'proj-cancel',
      draftDir: '/drafts/取消片',
      previewPath: join('/preview', 'preview.mp4'),
    })
    await saveAutomationRecord(record)
    const build = vi.fn(async () => { throw new Error('不应重建草稿') })
    const preview = vi.fn(async () => { throw new Error('不应重复渲染') })
    await expect(resumeAutomation(id, { build, preview })).rejects.toThrow(/没有未完成的步骤/)
    expect(build).not.toHaveBeenCalled()
    expect(preview).not.toHaveBeenCalled()
    const saved = await loadAutomationRecord(id)
    expect(saved.status).toBe('cancelled')
    expect(saved.previewPath).toBe(join('/preview', 'preview.mp4'))
  })

  it('读接口从 job 派生记录终态并落盘（job 是单一真相）', async () => {
    await scratchHome('vcauto-align-')
    const id = newAutomationId()
    const record = createAutomationRecord(id, textOnlyInput())
    record.jobId = 'job_align'
    await saveAutomationRecord(record)
    expect((await loadAutomationRecord(id)).status).toBe('running')

    /** Fresh service stub per job view: the deps cache freezes one registry per stub. */
    const serviceWithJob = (job: Record<string, unknown>): CreationService => {
      const service = Object.create(CreationService.prototype) as CreationService
      ;(service as unknown as { jobs: unknown }).jobs = { get: () => job, kill: vi.fn(), list: () => [] }
      return service
    }

    const view = await serviceWithJob({ id: 'job_align', status: 'completed', detail: '' }).aipddcutAutomation(id)
    expect(view.status).toBe('done')
    expect(view.phase).toBe('done')
    expect(view.phaseLabel).toBe('完成')
    // 派生结果已写回记录，panel 下次轮询即使 job 不可见也读到终态。
    expect((await loadAutomationRecord(id)).status).toBe('done')

    await saveAutomationRecord(Object.assign(record, { status: 'running', phase: 'preview' }))
    const cancelledView = await serviceWithJob({ id: 'job_align', status: 'killed', detail: '用户取消' }).aipddcutAutomation(id)
    expect(cancelledView.status).toBe('cancelled')
    expect(cancelledView.error).toBe('任务已取消')
  })
})


/** 临时目录，测试结束后删除。 */
async function scratchDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  cleanup.push(async () => {
    await rm(dir, { recursive: true, force: true })
  })
  return dir
}

/** 指向临时目录的 DSH_HOME，测试结束后恢复。 */
async function scratchHome(prefix: string): Promise<string> {
  const home = await scratchDir(prefix)
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  cleanup.push(async () => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  })
  return home
}

/** 按顺序返回预设回复的文本模型；记录每次收到的 user 内容，便于断言修复轮。 */
function sequencedLlm(replies: Array<string | Error>): { llm: LlmRunner; calls: Array<{ system: string; user: string }> } {
  const calls: Array<{ system: string; user: string }> = []
  let index = 0
  const llm = {
    selection: () => ({ provider: 'test', model: 'test-model' }),
    complete: async (input: { system: string; user: string }) => {
      calls.push({ system: input.system, user: input.user })
      const reply = replies[Math.min(index, replies.length - 1)]
      index += 1
      if (reply instanceof Error) throw reply
      return reply
    },
    json: async () => { throw new Error('不应直接调用 json') },
  } as unknown as LlmRunner
  return { llm, calls }
}

const goodPlanJson = JSON.stringify({
  title: '合规方案',
  segments: [
    { narration: '开场钩子', caption: '抓住注意力', durationSec: 3 },
    { narration: '第二点', caption: '讲清卖点', durationSec: 3 },
    { narration: '第三点', caption: '给出证据', durationSec: 2 },
    { narration: '收尾号召', caption: '立即行动', durationSec: 2 },
  ],
})

describe('AI 剪映自动化：分镜校验与自动修复', () => {
  it('按契约列出问题：段数、时长、字幕长度、重复与空段', () => {
    const input = textOnlyInput({ targetDurationSec: 10 })
    const issues = checkRawPlan({
      segments: [
        { narration: '一', caption: '这是一条明显超过二十个字的超长字幕内容需要被截断检查', durationSec: 0.5 },
        { narration: '', caption: '', durationSec: 3 },
        { narration: '三', caption: '重复字幕', durationSec: 3 },
        { narration: '四', caption: '重复字幕', durationSec: 3 },
      ],
    }, input)
    expect(issues.some(issue => issue.includes('durationSec'))).toBe(true)
    expect(issues.some(issue => issue.includes('超过 20 字'))).toBe(true)
    expect(issues.some(issue => issue.includes('重复'))).toBe(true)
    expect(issues.some(issue => issue.includes('都是空的'))).toBe(true)
  })

  it('空 segments 直接报没有返回分镜', () => {
    expect(checkRawPlan({}, textOnlyInput())).toEqual(['没有返回 segments 数组（至少 4 段）。'])
  })

  it('首版不合规时自动修复一轮，并记录修复提示', async () => {
    const { llm, calls } = sequencedLlm([
      JSON.stringify({ segments: [{ narration: '只有一段', durationSec: 2 }] }),
      goodPlanJson,
    ])
    const plan = await planAutomation(llm, textOnlyInput({ targetDurationSec: 10 }))
    expect(calls).toHaveLength(2)
    expect(calls[1]?.user).toContain('至少需要 4 段')
    expect(plan.segments).toHaveLength(4)
    expect(plan.warnings.some(warning => warning.includes('已自动修复分镜 1 轮'))).toBe(true)
  })

  it('首版合规时只调用一次', async () => {
    const { llm, calls } = sequencedLlm([goodPlanJson])
    const plan = await planAutomation(llm, textOnlyInput({ targetDurationSec: 10 }))
    expect(calls).toHaveLength(1)
    expect(plan.segments).toHaveLength(4)
  })

  it('修复轮失败时沿用首版并给出警告，不让任务失败', async () => {
    const { llm, calls } = sequencedLlm([
      JSON.stringify({ segments: [{ narration: '只有一段', durationSec: 2 }] }),
      new Error('模型超时'),
    ])
    const plan = await planAutomation(llm, textOnlyInput({ targetDurationSec: 10 }))
    expect(calls).toHaveLength(2)
    expect(plan.segments).toHaveLength(1)
    expect(plan.warnings.some(warning => warning.includes('自动修复失败'))).toBe(true)
  })

  it('首版 JSON 非法时带错误重问一次', async () => {
    const { llm, calls } = sequencedLlm(['不是 JSON', goodPlanJson])
    const plan = await planAutomation(llm, textOnlyInput({ targetDurationSec: 10 }))
    expect(calls).toHaveLength(2)
    expect(calls[1]?.user).toContain('不是合法 JSON')
    expect(plan.segments).toHaveLength(4)
  })

  it('素材描述拼进提示词；单个素材理解失败只记警告', async () => {
    const dir = await scratchDir('vcauto-vision-')
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    const good = join(dir, 'good.png')
    const bad = join(dir, 'bad.png')
    await writeFile(good, png)
    await writeFile(bad, png)
    const { llm, calls } = sequencedLlm([goodPlanJson])
    const seen: string[] = []
    const plan = await planAutomation(llm, textOnlyInput({ targetDurationSec: 10, mediaPaths: [good, bad] }), undefined, {
      describeAssets: async (asset) => {
        seen.push(asset.name)
        if (asset.name === 'bad.png') throw new Error('视觉模型不可用')
        return '一杯咖啡放在木桌上'
      },
    })
    expect(seen).toEqual(['good.png', 'bad.png'])
    expect(calls[0]?.user).toContain('素材内容描述')
    expect(calls[0]?.user).toContain('一杯咖啡放在木桌上')
    expect(plan.warnings.some(warning => warning.includes('bad.png 内容理解失败'))).toBe(true)
  })

  it('没有配置描述器时不调用视觉模型，提示词保持原样', () => {
    const prompt = buildPlanPrompt(textOnlyInput(), [])
    expect(prompt.user).not.toContain('素材内容描述')
  })

  it('校验新字段：字幕过密与关键帧越界', () => {    const issues = checkRawPlan({
    segments: [
      { narration: 'a', caption: '一二三四五六七八九十一二三四五六七八九十', durationSec: 1, keyframes: [{ atMs: 500 }, { atMs: 5000 }] },
    ],
  }, textOnlyInput({ targetDurationSec: 1 }))
  expect(issues.some(issue => issue.includes('太密'))).toBe(true)
  expect(issues.some(issue => issue.includes('关键帧时间落在片段之外'))).toBe(true)
  })

  it('给了素材时长时检查越界与重复区间，否则不报', () => {
    const raw = { segments: [
      { narration: 'a', durationSec: 5, sourceStartSec: 2 },
      { narration: 'b', durationSec: 5, sourceStartSec: 2 },
    ] }
    const input = textOnlyInput({ targetDurationSec: 10 })
    expect(checkRawPlan(raw, input).some(issue => issue.includes('素材只有'))).toBe(false)
    const issues = checkRawPlan(raw, input, [6000, 6000])
    expect(issues.some(issue => issue.includes('素材只有'))).toBe(true)
    expect(issues.some(issue => issue.includes('同一段素材区间'))).toBe(true)
  })

  it('归一化保留 emphasis/转场/关键帧，并钳制非法值', () => {
    const plan = normalizePlan({
      segments: [{
        narration: '口播', caption: '重点词字幕', durationSec: 4,
        emphasis: [0, 2, 2, 99], transition: { type: 'wipe', durationSec: 0.6 },
        speed: 99, volume: -1, keyframes: [{ atMs: 0, scale: 1 }, { atMs: 3000, scale: 8 }],
      }, { narration: '二', durationSec: 3 }, { narration: '三', durationSec: 3 }, { narration: '四', durationSec: 3 }],
    }, textOnlyInput(), [])
    const first = plan.segments[0]!
    expect(first.emphasis).toEqual([0, 2])
    expect(first.transition).toEqual({ type: 'wipe', durationMs: 600 })
    expect(first.speed).toBe(10)
    expect(first.volume).toBe(0)
    expect(first.keyframes?.[1]?.scale).toBe(8)
  })
})

describe('AI 剪映自动化：单段局部重写', () => {
  const basePlan = () => normalizePlan({
    title: '局部重写',
    segments: [
      { narration: '第一段原文', caption: '第一', durationSec: 2 },
      { narration: '第二段原文', caption: '第二', durationSec: 3 },
      { narration: '第三段原文', caption: '第三', durationSec: 2 },
    ],
  }, textOnlyInput({ generatePreview: false }), [])

  it('只替换目标段，其余段逐字段保留并重算总时长', async () => {
    const plan = basePlan()
    const { llm } = sequencedLlm([JSON.stringify({ narration: '第二段改写', caption: '改写', durationSec: 5 })])
    const next = await replanSegment(llm, textOnlyInput({ generatePreview: false }), plan, 2, '更短更口语')
    expect(next.segments[0]).toEqual(plan.segments[0])
    expect(next.segments[2]).toEqual(plan.segments[2])
    expect(next.segments[1]?.narration).toBe('第二段改写')
    expect(next.segments[1]?.durationMs).toBe(5000)
    expect(next.totalDurationMs).toBe(2000 + 5000 + 2000)
    expect(next.warnings.some(warning => warning.includes('第 2 段已按要求重写'))).toBe(true)
  })

  it('越界段号与空要求直接报错', async () => {
    const { llm } = sequencedLlm([goodPlanJson])
    await expect(replanSegment(llm, textOnlyInput(), basePlan(), 9, '改一下')).rejects.toThrow(/超出范围/)
    await expect(replanSegment(llm, textOnlyInput(), basePlan(), 1, '  ')).rejects.toThrow(/具体要求/)
  })

  it('模型返回空文案时报错，不产出半成品', async () => {
    const { llm } = sequencedLlm([JSON.stringify({ narration: '', caption: '' })])
    await expect(replanSegment(llm, textOnlyInput(), basePlan(), 1, '重写')).rejects.toThrow(/有效文案/)
  })
})
