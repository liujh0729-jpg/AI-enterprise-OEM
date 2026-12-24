// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')
const read = (file: string): string => readFileSync(resolve(panelDir, file), 'utf8')

interface PanelState {
  view: string
  data: unknown
  automation: Record<string, unknown>
  settingsSection: string
}

interface PanelRuntime {
  state: PanelState
  render(): void
  renderSettings(): string
  refresh: () => void
  api: (path: string, body?: unknown) => Promise<unknown>
}

interface PanelWindow {
  DramaPanel?: PanelRuntime
}

function boot(): PanelRuntime {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer" class="dp-config"></div>'
  const runtimeWindow = {
    addEventListener() {},
    parent: { postMessage() {} },
  } as unknown as PanelWindow
  const sandbox = {
    window: runtimeWindow,
    document,
    location: window.location,
    localStorage: window.localStorage,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    console,
  }
  runInNewContext([read('locales.js'), read('core.js'), read('app.js')].join('\n;\n'), sandbox)
  const dp = runtimeWindow.DramaPanel
  if (dp === undefined) throw new Error('panel scripts did not install window.DramaPanel')
  dp.refresh = vi.fn()
  dp.api = vi.fn(async () => ({}))
  runInNewContext(read('events.js'), sandbox)
  return dp
}

/** 新契约的库：精选模板 + 自建模板 + 内置/自建预设 + 草稿。 */
function seedLibrary(): Record<string, unknown> {
  return {
    templates: [{
      id: 'koubo-three-act', name: '口播三幕', tagline: '开场钩子', description: '口播结构',
      category: '口播', aspect: '9:16', style: 'voiceover', targetDurationSec: 30, accent: '#E33E3E',
      structure: ['开场', '三点', '行动号召'], tips: ['短句'], placeholders: ['主题', '卖点'],
      exampleBrief: '介绍保温杯', source: 'featured',
    }],
    customTemplates: [{
      id: 'custom-1', name: '门店口播', type: 'voiceover', style: 'voiceover', aspect: '9:16',
      targetDurationSec: 45, description: '门店引流口播', brief: '介绍门店活动', mediaHint: '',
      source: 'custom', createdAt: '2026-12-14T00:00:00.000Z', updatedAt: '2026-12-14T00:00:00.000Z',
    }],
    presets: [{
      id: 'preset-builtin', name: '开场字卡', description: '开场结构', category: '开场',
      durationUs: 4_000_000, itemCount: 3, placeholderCount: 2,
      placeholders: ['text1', 'image1'], updatedAt: '2026-12-14T00:00:00.000Z', builtin: true,
    }, {
      id: 'preset-mine', name: '门店卖点', description: '自建结构', category: '卖点',
      durationUs: 6_000_000, itemCount: 4, placeholderCount: 1,
      placeholders: ['text1'], updatedAt: '2026-12-14T00:00:00.000Z', builtin: false,
    }],
    drafts: [{
      id: 'draft-a', name: '门店引流', width: 1080, height: 1920, durationUs: 15_000_000,
      trackCount: 3, materialCount: 8, cover: '', updatedAt: '2026-12-14T00:00:00.000Z',
    }],
    errors: {},
  }
}

function seed(dp: PanelRuntime): void {
  dp.state.view = 'aipddcut-ai'
  dp.state.data = {
    settings: { workspaceDir: '/tmp/workspace', aipddcutDir: '' },
    projects: [{ id: 'proj-1', title: '示例项目' }],
  }
  dp.state.automation = {
    tab: 'library',
    mode: '',
    showSettings: false,
    templateId: '',
    customTemplateId: '',
    templateType: 'voiceover',
    templateName: '',
    libraryFilter: 'all',
    libraryCategory: '',
    brief: '',
    media: '',
    aspect: '',
    style: 'voiceover',
    duration: '30',
    plan: null,
    automationId: '',
    record: null,
    error: '',
    busy: false,
    libraryLoading: false,
    libraryError: '',
    libraryErrors: {},
    automations: [{
      id: 'auto-1', status: 'done', projectId: 'proj-1', title: '门店引流草稿',
      createdAt: '2026-12-14T00:00:00.000Z',
    }],
    automationsLoading: false,
    presetApplyId: '',
    library: seedLibrary(),
  }
}

function html(): string {
  return document.getElementById('app')?.innerHTML || ''
}

function click(selector: string): void {
  const button = document.querySelector(selector) as HTMLElement | null
  if (!button) throw new Error('missing ' + selector)
  button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
}

describe('AI 剪映自动化面板', () => {
  it('默认进入模板库，只有模板库/预设库/草稿库三个页签，没有开始创作入口', () => {
    const dp = boot()
    seed(dp)
    delete (dp.state.automation).tab
    dp.render()
    const body = html()
    expect(body).toContain('模板库')
    expect(body).toContain('预设库')
    expect(body).toContain('草稿库')
    expect(body).toContain('data-act="vc-tab" data-tab="library"')
    expect(body).toContain('data-act="vc-tab" data-tab="presets"')
    expect(body).toContain('data-act="vc-tab" data-tab="drafts"')
    expect(body).toContain('data-act="vc-template-create"')
    expect(body).not.toContain('data-tab="create"')
    expect(body).not.toContain('开始创作')
    expect(body).not.toContain('data-act="vc-settings-open"')
    expect(body).not.toContain('id="vcai-brief"')
  })

  it('切到模板库页签：精选与我的模板同网格，并有创建模板主按钮', () => {
    const dp = boot()
    seed(dp)
    dp.render()
    click('[data-act="vc-tab"][data-tab="library"]')
    const body = html()
    expect(dp.state.automation.tab).toBe('library')
    expect(body).toContain('模板库')
    expect(body).toContain('预设库')
    expect(body).toContain('草稿库')
    expect(body).toContain('data-act="vc-template-create"')
    expect(body).toContain('口播三幕')
    expect(body).toContain('门店口播')
    expect(body).toContain('精选')
    expect(body).toContain('我的')
    expect(body).toContain('data-act="vc-template-use" data-template="koubo-three-act"')
    expect(body).toContain('data-act="vc-custom-use" data-template="custom-1"')
    expect(body).toContain('data-act="vc-custom-delete" data-template="custom-1"')
    // 精选模板带自动播放的案例短片，自建模板没有随包短片。
    expect(body).toContain('/api/drama/aipddcut/template/preview?id=koubo-three-act')
    expect(body.match(/vcai-cover-video/g)).toHaveLength(1)
    // 模板库里不再同时渲染创作表单。
    expect(body).not.toContain('id="vcai-brief"')
  })

  it('筛选「我的」只留自建模板，品类 chip 来自库里的品类', () => {
    const dp = boot()
    seed(dp)
    dp.render()
    click('[data-act="vc-tab"][data-tab="library"]')
    click('[data-act="vc-library-filter"][data-filter="custom"]')
    const body = html()
    expect(body).toContain('门店口播')
    expect(body).not.toContain('口播三幕')
    expect(body).toContain('data-act="vc-library-category"')
  })

  it('库为空时说明可以创建口播模板，而不是只说暂无模板', () => {
    const dp = boot()
    seed(dp)
    const library = dp.state.automation.library as Record<string, unknown>
    library.templates = []
    library.customTemplates = []
    dp.render()
    click('[data-act="vc-tab"][data-tab="library"]')
    const body = html()
    expect(body).toContain('创建模板')
    expect(body).toContain('内置精选模板')
    expect(body).not.toContain('暂无模板')
  })

  it('创建模板模式出现类型选择与模板名称，风格随类型同步', () => {
    const dp = boot()
    seed(dp)
    dp.render()
    click('[data-act="vc-tab"][data-tab="library"]')
    click('[data-act="vc-template-create"]')
    expect(dp.state.automation.tab).toBe('library')
    let body = html()
    expect(body).toContain('id="vcai-template-name"')
    expect(body).toContain('data-act="vc-template-type" data-type="voiceover"')
    expect(body).toContain('data-act="vc-template-type" data-type="storyboard"')
    expect(body).toContain('data-act="vc-template-type" data-type="montage"')
    expect(body).toContain('data-act="vc-back-library"')
    expect(body).toContain('id="vcai-brief"')

    click('[data-act="vc-template-type"][data-type="montage"]')
    body = html()
    expect(dp.state.automation.templateType).toBe('montage')
    expect(dp.state.automation.style).toBe('montage')
    const style = document.getElementById('vcai-style') as HTMLSelectElement
    expect(style.value).toBe('montage')
  })

  it('使用精选模板进入深度制作表单，并显示模板结构', () => {
    const dp = boot()
    seed(dp)
    dp.render()
    click('[data-act="vc-tab"][data-tab="library"]')
    click('[data-act="vc-template-use"][data-template="koubo-three-act"]')
    const body = html()
    expect(dp.state.automation.mode).toBe('featured')
    expect(dp.state.automation.tab).toBe('library')
    expect(dp.state.automation.templateId).toBe('koubo-three-act')
    expect(body).toContain('当前模板')
    expect(body).toContain('口播结构')
    expect(body).toContain('行动号召')
    expect(body).toContain('id="vcai-brief"')
    expect(body).toContain('data-act="aipddcut-plan"')
    expect(body).toContain('data-act="vc-back-library"')
  })

  it('使用自建模板回填口播稿，且不把自建 id 当成精选 templateId', () => {
    const dp = boot()
    seed(dp)
    dp.render()
    click('[data-act="vc-tab"][data-tab="library"]')
    click('[data-act="vc-custom-use"][data-template="custom-1"]')
    const body = html()
    expect(dp.state.automation.mode).toBe('custom')
    expect(dp.state.automation.tab).toBe('library')
    expect(dp.state.automation.customTemplateId).toBe('custom-1')
    expect(dp.state.automation.templateId).toBe('')
    expect(dp.state.automation.brief).toBe('介绍门店活动')
    expect(body).toContain('当前自建模板')
  })

  it('生成结果区提供保存为我的模板与保存为预设', () => {
    const dp = boot()
    seed(dp)
    dp.state.automation.mode = 'featured'
    dp.state.automation.tab = 'create'
    dp.state.automation.record = { id: 'auto-1', status: 'done', draftDir: '/tmp/draft', warnings: [] }
    dp.render()
    const body = html()
    expect(body).toContain('data-act="vc-save-template"')
    expect(body).toContain('data-act="vc-save-preset" data-id="auto-1"')
    expect(body).toContain('data-act="aipddcut-open-editor"')
  })

  it('预设库混排内置与我的，内置没有删除按钮，并提供从最近生成创建', () => {
    const dp = boot()
    seed(dp)
    dp.state.automation.tab = 'presets'
    dp.render()
    const body = html()
    expect(body).toContain('开场字卡')
    expect(body).toContain('门店卖点')
    expect(body).toContain('内置')
    expect(body).toContain('我的')
    expect(body).toContain('从最近生成创建')
    expect(body).toContain('id="vcai-preset-automation"')
    expect(body).toContain('data-act="vc-preset-delete" data-id="preset-mine"')
    expect(body).not.toContain('data-act="vc-preset-delete" data-id="preset-builtin"')
    expect(body).not.toContain('从项目提取')
  })

  it('没有可用生成记录时提示先生成一条草稿', () => {
    const dp = boot()
    seed(dp)
    dp.state.automation.tab = 'presets'
    dp.state.automation.automations = []
    dp.render()
    const body = html()
    expect(body).toContain('从最近生成创建')
    expect(body).toContain('先在模板库生成一条草稿')
    expect(body).not.toContain('id="vcai-preset-automation"')
  })

  it('点套用后表单出现在预设库顶部，提交会调用 apply_draft', async () => {
    const dp = boot()
    seed(dp)
    dp.state.automation.tab = 'presets'
    dp.render()
    click('[data-act="vc-preset-apply"][data-id="preset-builtin"]')
    const body = html()
    expect(body).toContain('id="vcai-preset-replacements"')
    expect(body).toContain('data-act="vc-preset-run"')
    // 表单排在预设网格之前，点击后无需滚到底部才能看到。
    expect(body.indexOf('vcai-apply')).toBeLessThan(body.indexOf('vcai-grid'))
    click('[data-act="vc-preset-run"]')
    await vi.waitFor(() => {
      expect(dp.api).toHaveBeenCalledWith('/aipddcut/presets', expect.objectContaining({
        action: 'apply_draft',
        presetId: 'preset-builtin',
      }))
    })
  })

  it('草稿库保留安装、重命名与删除', () => {
    const dp = boot()
    seed(dp)
    dp.state.automation.tab = 'drafts'
    dp.render()
    const body = html()
    expect(body).toContain('门店引流')
    expect(body).toContain('vc-draft-install')
    expect(body).toContain('vc-draft-rename')
    expect(body).toContain('vc-draft-delete')
  })

  it('全局设置三分区：创作承载 AI 剪映自动化与目录同步，不再有页内设置入口', () => {
    const dp = boot()
    seed(dp)
    dp.state.view = 'settings'
    dp.state.settingsSection = 'production'
    dp.render()
    const body = html()
    expect(body).toContain('影视生产设置')
    expect(body).toContain('AI 剪映自动化')
    expect(body).toContain('id="set-aipddcut-dir"')
    expect(body).toContain('id="set-workspace"')
    expect(body).toContain('id="set-sync-project"')
    expect(body).not.toContain('影视资产与目录')
    expect(document.querySelectorAll('.settings-nav button')).toHaveLength(3)

    dp.state.view = 'aipddcut-ai'
    dp.render()
    expect(html()).not.toContain('data-act="vc-settings-open"')
    expect(html()).not.toContain('data-act="vc-settings-close"')
  })

  it('旧 directory 分区 id 归到创作分区，剪辑草稿目录跟着落位', () => {
    const dp = boot()
    seed(dp)
    dp.state.settingsSection = 'directory'
    const section = dp.renderSettings()
    expect(section).toContain('id="set-aipddcut-dir"')
    expect(section).toContain('id="set-workspace"')
    expect(section).toContain('id="set-sync-project"')
    expect(section).toContain('id="set-sync-local"')
    expect(section).toContain('id="set-sync-cloud"')
    expect(section).toContain('id="set-appearance"')
  })
})
