/**
 * 真实 composition 冒烟：用 mock ctx 启动插件本体，跑文本主链并打本机 HTTP。
 *
 * 只覆盖不花钱的路径：文本模型是 fake，媒体网关返回不可用。媒体阶段与会联网的
 * 动作（`drama_media`、`drama_tos`、`drama_research`）在没有运行时密钥时**跳过**
 * 并在结尾打印 `media=skipped`，不伪造产物；已删除的 `drama_backend` 不再调用。
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'drama-smoke-'))
process.env.DSH_HOME = home

const module = await import('../lib/index.js')

function fakeReply(prompt) {
  if (prompt.includes('片段摘要') || prompt.includes('这是第')) {
    return JSON.stringify({
      summary: '少女在雨夜捡到一枚会说话的铜钱。',
      characters: [
        { name: '阿绫', appearance: '十八岁，短发，青色短打', personality: '倔强、心软' },
        { name: '铜钱', appearance: '一枚旧铜钱', personality: '嘴碎、贪吃' },
      ],
      events: ['雨夜相遇', '铜钱开口'],
    })
  }
  if (prompt.includes('请拆成恰好')) {
    return JSON.stringify({
      episodes: [
        { title: '雨夜捡钱', summary: '阿绫在雨夜捡到铜钱，铜钱开口要吃饭。', keyEvents: ['捡钱', '开口'], hook: '铜钱说要找主人' },
        { title: '第一顿饭', summary: '阿绫用最后的钱给铜钱买面，铜钱透露主人是失踪的铸钱匠。', keyEvents: ['买面', '透露身份'], hook: '铸钱匠出现在门口' },
      ],
    })
  }
  if (prompt.includes('首帧文生图') || (prompt.includes('请写') && prompt.includes('beat'))) {
    return JSON.stringify({
      beats: [
        { title: '捡钱', scene: '雨巷', characters: ['阿绫'], action: '阿绫弯腰捡起水洼里的铜钱', dialogue: [{ speaker: '铜钱', text: '姑娘，先请我吃碗面。' }], narration: '', imagePrompt: '', videoPrompt: '雨夜巷口，阿绫捡起铜钱', durationSec: 5 },
        { title: '开口', scene: '雨巷', characters: ['阿绫'], action: '阿绫把铜钱举到眼前，铜钱眨眼', dialogue: [], narration: '铜钱开口说话', imagePrompt: '', videoPrompt: '阿绫举着铜钱，雨滴落下', durationSec: 4 },
      ],
    })
  }
  if (prompt.includes('原故事')) {
    return JSON.stringify({ story: '雨夜。阿绫捡起铜钱，铜钱立刻开口：“先请我吃碗面。”', changes: ['开场更快'] })
  }
  if (prompt.includes('关键事件：') && prompt.includes('本集：')) {
    return JSON.stringify({ story: '雨夜，阿绫在巷口捡到一枚铜钱。铜钱忽然开口：“姑娘，先请我吃碗面。”', hook: '铜钱说要找主人', notes: '' })
  }
  if (prompt.includes('优化要求')) {
    return JSON.stringify({ story: '雨夜。阿绫捡起铜钱，铜钱立刻开口：“先请我吃碗面。”', changes: ['开场更快'] })
  }
  if (prompt.includes('设定集人物') || prompt.includes('人物卡')) {
    return JSON.stringify({ characters: [{ name: '阿绫', aliases: [], role: '主角', age: '18', appearance: '青色短打', personality: '倔强', facePrompt: '短发、圆眼', voiceHint: '清亮少女音' }] })
  }
  if (prompt.includes('各集分镜') || prompt.includes('场景清单')) {
    return JSON.stringify({ scenes: [{ name: '雨巷', description: '旧城雨夜小巷，青石板反光', imagePrompt: '雨夜旧巷，青石板反光，电影感', reversePrompt: '从巷尾回望巷口' }] })
  }
  if (prompt.includes('"props"') || prompt.includes('道具')) {
    return JSON.stringify({ props: [{ name: '旧铜钱', description: '边缘磨损的铜钱，会说话' }] })
  }
  throw new Error('未识别的提示词：' + prompt.slice(0, 80))
}

/**
 * 最小任务注册表：插件通过 `ctx.get('jobs')` 取宿主任务服务，状态沿用宿主词表
 * `running → completed | failed | killed`（见 `@deepseek-ai/dsh-jobs` 的 JobStatus）。
 */
const jobViews = new Map()
let jobSeq = 0
const jobRegistry = {
  start(spec) {
    const id = 'drama-' + (++jobSeq)
    const view = { id, kind: spec.kind, label: spec.label, status: 'running', startedAt: Date.now(), output: { total: 0, earliest: 0 } }
    jobViews.set(id, view)
    const handle = {
      id,
      updateProgress(line) { view.progress = line },
      append() {},
    }
    const handleRun = spec.run(handle)
    Promise.resolve(handleRun.done).then((result) => {
      view.status = result?.status === 'completed' ? 'completed' : result?.status === 'killed' ? 'killed' : 'failed'
      if (result?.detail !== undefined) view.detail = result.detail
      view.finishedAt = Date.now()
    })
    return id
  },
  list() { return [...jobViews.values()] },
  get(id) {
    const view = jobViews.get(String(id))
    if (view === undefined) {
      // 与宿主注册表一致：未知任务抛带结构化 code 的错误，v1 据此映射 404。
      const error = new Error(`任务 ${id} 不存在`)
      error.code = 'JOB_NOT_FOUND'
      throw error
    }
    return view
  },
  kill(id) {
    const view = jobViews.get(String(id))
    if (!view || view.status !== 'running') return 'already-finished'
    view.status = 'killed'
    view.finishedAt = Date.now()
    return 'requested'
  },
  attachController() { return () => {} },
}

const ctx = {
  logger: { info() {}, warn() {} },
  effects: [],
  tools: {
    defs: [],
    register(def) { this.defs.push(def); return () => {} },
  },
  webServer: { routes: [], register(route) { this.routes.push(route); return () => {} } },
  skills: { list: [], register(def) { this.list.push(def); return () => {} } },
  effect(fn) { const dispose = fn(); if (typeof dispose === 'function') this.effects.push(dispose) },
  get(name) { return name === 'jobs' ? jobRegistry : undefined },
  agentDefaultModel: { currentSelection: () => ({ provider: 'mock', model: 'mock-text' }) },
  aipddMedia: {
    api: {
      hasAipddKey: async () => false,
      aipddBaseUrl: () => 'https://aipdd.invalid/v1',
    },
    volc: {
      hasVolcKey: async () => false,
      VOLC_MEDIAKIT_DEFAULT_BASE_URL: 'https://mediakit.invalid',
    },
  },
  llm: {
    listProviders: () => [{ id: 'mock', name: 'Mock' }],
    listModels: () => [{ id: 'mock-text', name: 'Mock Text' }],
    prepareCall: async (config) => ({
      config,
      async *stream(request) {
        const user = request.messages.find(item => item.role === 'user')
        const prompt = user.content[0].text
        yield { type: 'text-delta', text: fakeReply(prompt) }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    }),
  },
}

await module.apply(ctx)
assert.equal(module.name, 'awbotdsh-media')
// 注册面：18 个旧名工具（17 个 drama_* + creation_models）、6 个 creation_* 上下文别名、
// creation_tools 与 30 个 aipdd_drama_*、29 个 vectcut_*，合计 84。
assert.ok(ctx.tools.defs.length >= 80, '工具未注册：' + ctx.tools.defs.length)
const skillNames = ctx.skills.list.map(skill => skill.name)
assert.ok(skillNames.includes('aipdd-drama'), '创作技能未注册')
assert.ok(skillNames.includes('aipdd-vectcut'), '剪辑技能未注册')
assert.ok(ctx.webServer.routes.length >= 3, '路由未注册')

const tools = new Map(ctx.tools.defs.map(def => [def.name, def]))
for (const name of ['drama_check', 'creation_models', 'creation_project', 'creation_story', 'creation_canvas', 'creation_generate', 'creation_job', 'creation_library', 'creation_tools']) {
  assert.ok(tools.has(name), '缺少工具 ' + name)
}
const exec = { signal: new AbortController().signal }

async function call(name, args = {}) {
  const def = tools.get(name)
  assert.ok(def, '缺少工具 ' + name)
  return JSON.parse(await def.execute(args, exec))
}

const check = await call('drama_check')
assert.equal(check.text.ok, true)
// 媒体阶段需要 AIPDD 运行时密钥：没有就明确跳过，绝不发起付费调用；有也不在这里消费额度。
const mediaSkipped = check.media.available !== true
if (mediaSkipped) console.log('skip: 媒体阶段（portraits/scenes/frames/videos/audio/compose/enhance）未执行：' + (check.media.detail || '媒体网关不可用'))

const created = await call('creation_project', {
  action: 'create',
  title: '雨夜铜钱',
  source: '雨夜，阿绫在巷口捡到一枚会说话的铜钱。铜钱说要找主人。',
  targetEpisodes: 2,
})
assert.equal(created.project.id, '雨夜铜钱')

const empty = await call('creation_project', { action: 'create', projectId: 'empty-project' })
assert.equal(empty.project.id, 'empty-project')
assert.equal(empty.project.title, '未命名项目')
assert.equal(empty.project.sourceChars, 0)
const emptyIngest = await call('creation_story', { action: 'ingest', projectId: 'empty-project' })
for (let index = 0; index < 50; index += 1) {
  const status = await call('creation_job', { action: 'status', jobId: emptyIngest.job.id })
  if (status.job.status === 'completed') throw new Error('空项目解析不应成功')
  if (status.job.status === 'failed') {
    assert.match(status.job.detail, /还没有小说正文/)
    break
  }
  await new Promise(resolve => setTimeout(resolve, 20))
}
await call('creation_project', { action: 'delete', projectId: 'empty-project', confirm: true })

async function run(name, args) {
  const row = await call(name, args)
  assert.ok(row.job, name + ' 没有返回 job')
  for (let index = 0; index < 50; index += 1) {
    const status = await call('creation_job', { action: 'status', jobId: row.job.id })
    if (status.job.status === 'completed') return status.job
    if (status.job.status === 'failed') throw new Error(name + ' 失败：' + status.job.detail)
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error(name + ' 超时')
}

await run('creation_story', { action: 'ingest', projectId: '雨夜铜钱' })
await run('creation_story', { action: 'episodes', projectId: '雨夜铜钱', count: 2 })
await run('creation_story', { action: 'story', projectId: '雨夜铜钱', episode: 1 })
await run('creation_story', { action: 'script', projectId: '雨夜铜钱', episode: 1 })
await run('creation_story', { action: 'plan', projectId: '雨夜铜钱', kind: 'characters' })
await run('creation_story', { action: 'plan', projectId: '雨夜铜钱', kind: 'scenes' })
await run('creation_story', { action: 'plan', projectId: '雨夜铜钱', kind: 'props' })
const lastJob = await run('creation_story', { action: 'prompts', projectId: '雨夜铜钱' })
const exported = await call('creation_project', { action: 'export', projectId: '雨夜铜钱' })
const detail = await call('creation_canvas', { action: 'detail', projectId: '雨夜铜钱' })
assert.equal(detail.project.id, '雨夜铜钱')

const projectFile = join(home, 'awbotdsh-media', 'projects', '雨夜铜钱', 'project.json')
const project = JSON.parse(await readFile(projectFile, 'utf8'))
assert.equal(project.episodes[0].beats.length, 2)
assert.ok(project.episodes[0].beats[0].imagePrompt)
assert.ok(project.characters.length >= 1)
assert.ok(project.scenes.length >= 1)
assert.ok(exported.files.includes('README.md'))

// 3D 服装设计（内置引擎）：不依赖外部 Style3D / UE，也不依赖外部模型或网络。
const garmentEnv = await call('creation_garment', { action: 'env' })
assert.equal(garmentEnv.engineReady, true, '内置版型引擎应始终就绪')
assert.equal(garmentEnv.ready, true, '3D 服装设计内置引擎应始终就绪')
const garmentTemplates = await call('creation_garment', { action: 'templates' })
assert.equal(garmentTemplates.templates.length, 5, '应有 5 套内置版型模板')
assert.deepEqual(
  garmentTemplates.templates.map(template => template.id).sort(),
  ['dress', 'shirt', 'skirt', 'tee', 'trousers'],
)
const garment = (await call('creation_garment', {
  action: 'create',
  projectId: '雨夜铜钱',
  title: '冒烟款式',
  templateId: 'dress',
})).garment
assert.ok(garment.id, '新建款式应返回 id')
assert.equal(garment.projectId, '雨夜铜钱')
assert.ok(garment.pieces.length >= 1, '新建款式应自带可直接试衣的版片')
assert.ok(garment.sewings.length >= 1, '新建款式应自带缝合线')
const simulated = await call('creation_garment', {
  action: 'simulate',
  projectId: '雨夜铜钱',
  garmentId: garment.id,
  frames: 10,
})
assert.equal(simulated.ok, true, '宿主端 PBD 布料模拟应成功')
assert.equal(simulated.frames, 10)
assert.ok(simulated.pieces >= 1)
assert.ok(simulated.vertices > 0)
const exportedGlb = await call('creation_garment', {
  action: 'export',
  projectId: '雨夜铜钱',
  garmentId: garment.id,
  format: 'glb',
})
assert.equal(exportedGlb.format, 'glb')
assert.ok(exportedGlb.file, '导出 GLB 应返回文件路径')
assert.ok(exportedGlb.url.startsWith('/drama-media/'), '导出 GLB 应返回预览地址')
assert.ok(exportedGlb.bytes > 0, '导出的 GLB 应非空')
const exportedDxf = await call('creation_garment', {
  action: 'export',
  projectId: '雨夜铜钱',
  garmentId: garment.id,
  format: 'dxf',
})
assert.equal(exportedDxf.format, 'dxf')
assert.ok(exportedDxf.file)
assert.ok(exportedDxf.url.startsWith('/drama-media/'))
// 图片生成 3D 未配置 3D 模型时不发起外部调用，返回 ok=false 与可操作错误。
const catalog3d = await call('creation_garment', { action: 'catalog3d' })
assert.ok(Array.isArray(catalog3d.options), 'catalog3d 应返回模型选项列表')
if (catalog3d.defaultModel === undefined) {
  const missing3d = await call('creation_garment', {
    action: 'generate3d',
    projectId: '雨夜铜钱',
    garmentId: garment.id,
    imageBase64: 'data:image/png;base64,iVBORw0KGgo=',
  })
  assert.equal(missing3d.ok, false, '未配置 3D 模型时 generate3d 应返回 ok=false')
  assert.ok(missing3d.error.includes('设置 → 模型'), '未配置 3D 模型时应提示去「设置 → 模型」：' + missing3d.error)
}

const { createServer } = await import('node:http')
const server = createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://localhost')
  const route = ctx.webServer.routes.find(row =>
    row.kind === 'exact' ? url.pathname === row.path : url.pathname === row.path.replace(/\/$/, '') || url.pathname.startsWith(row.path))
  if (!route) {
    res.writeHead(404).end('not found')
    return
  }
  Promise.resolve(route.handler(req, res, req.headers['x-smoke-owner'] === '1' ? { principal: { kind: 'owner' } } : undefined)).catch((error) => {
    res.writeHead(500).end(String(error && error.message))
  })
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
// 只测试用的回环服务：不阻止 Node 退出，避免 keep-alive 连接把冒烟挂在收尾阶段。
server.unref()
const port = server.address().port
const base = 'http://127.0.0.1:' + port
function fetchT(path, init = {}) {
  // 冒烟不能挂在失效的请求上：每个请求 10s 超时，超时即失败。
  return fetch(base + path, { ...init, signal: AbortSignal.timeout(10_000) })
}
function ownerFetch(path, init = {}) {
  return fetchT(path, { ...init, headers: { ...init.headers, 'x-smoke-owner': '1' } })
}
const panelResponse = await ownerFetch('/drama')
assert.equal(panelResponse.status, 200)
const panelHtml = await panelResponse.text()
assert.ok(!panelHtml.includes('drama-token'), '面板不应注入共享 token')
assert.equal((await ownerFetch('/drama/locales.js')).status, 200)
assert.equal((await ownerFetch('/drama/core.js')).status, 200)
assert.equal((await ownerFetch('/drama/canvas.js')).status, 200)
assert.equal((await ownerFetch('/drama/app.js')).status, 200)
assert.equal((await ownerFetch('/drama/events.js')).status, 200)
assert.equal((await fetchT('/api/drama/state')).status, 403)
const stateResponse = await ownerFetch('/api/drama/state')
assert.equal(stateResponse.status, 200)
const stateBody = await stateResponse.json()
assert.ok(Array.isArray(stateBody.projects))
const settingsResponse = await ownerFetch('/api/drama/settings', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ aspectRatio: '16:9' }),
})
assert.equal(settingsResponse.status, 200)
const settingsBody = await settingsResponse.json()
assert.equal(settingsBody.settings.aspectRatio, '16:9')
const canvasResponse = await ownerFetch('/api/drama/canvas', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ projectId: '雨夜铜钱', positions: { upload: { x: 10, y: 20 }, script: { x: 300, y: 40 } } }),
})
assert.equal(canvasResponse.status, 200)
const canvasBody = await canvasResponse.json()
assert.deepEqual(canvasBody.positions.upload, { x: 10, y: 20 })
const canvasRead = await (await ownerFetch('/api/drama/canvas?id=' + encodeURIComponent('雨夜铜钱'))).json()
assert.deepEqual(canvasRead.positions.script, { x: 300, y: 40 })

// `/api/creation/v1`：只读资源 + 写命令的 confirm/bind/resume 契约（docs/CONTRACT.md §1）。
const v1 = '/api/creation/v1'
assert.equal((await fetchT(v1 + '/projects')).status, 403)
const listResponse = await ownerFetch(v1 + '/projects')
assert.equal(listResponse.status, 200)
const listBody = await listResponse.json()
assert.ok(listBody.data.items.some(item => item.id === '雨夜铜钱'), 'v1 项目列表缺少项目')
assert.ok(!JSON.stringify(listBody).includes(home), 'v1 列表不应泄漏本机路径')
const v1Project = await (await ownerFetch(v1 + '/projects/' + encodeURIComponent('雨夜铜钱'))).json()
assert.equal(v1Project.data.project.id, '雨夜铜钱')
assert.ok(v1Project.data.canvas.upload, 'v1 详情缺少画布坐标')
const v1Job = await (await ownerFetch(v1 + '/jobs/' + encodeURIComponent(lastJob.id))).json()
assert.equal(v1Job.data.id, lastJob.id)
const missingJob = await ownerFetch(v1 + '/jobs/no-such-job')
assert.equal(missingJob.status, 404)
assert.equal((await missingJob.json()).error.code, 'NOT_FOUND')
const unconfirmedDelete = await ownerFetch(v1 + '/projects/' + encodeURIComponent('雨夜铜钱'), { method: 'DELETE' })
assert.equal(unconfirmedDelete.status, 409)
const unconfirmedBody = await unconfirmedDelete.json()
assert.equal(unconfirmedBody.error.code, 'CONFLICT')
assert.equal(unconfirmedBody.error.details.reason, 'confirmation_required')
const badBind = await ownerFetch(v1 + '/projects/' + encodeURIComponent('雨夜铜钱') + '/artifacts/art-1/bind', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ groupId: 'group-1', episode: 1, beat: 1, slot: 'poster' }),
})
assert.equal(badBind.status, 400)
assert.equal((await badBind.json()).error.code, 'INVALID_REQUEST')
const resume = await ownerFetch(v1 + '/jobs/' + encodeURIComponent(lastJob.id) + '/resume', { method: 'POST' })
assert.equal(resume.status, 409)
const resumeBody = await resume.json()
assert.ok(['no_resumable_steps', 'checkpoint_missing', 'job_running', 'job_cancelled'].includes(resumeBody.error.details.reason), 'v1 恢复只重跑失败 Step，无可恢复 Step 明确 409')
assert.equal(resumeBody.error.details.implemented, true, 'v1 恢复已接入 Step 检查点')
// fetch 的 keep-alive 连接会让 server.close() 一直等待；先断开全部连接再关闭。
server.closeAllConnections()
await new Promise(resolve => server.close(resolve))

for (const dispose of ctx.effects.reverse()) await dispose()
await rm(home, { recursive: true, force: true })
console.log('smoke ok: tools=' + ctx.tools.defs.length + ' routes=' + ctx.webServer.routes.length + ' project=' + project.id + ' media=' + (mediaSkipped ? 'skipped(no-aipdd-key)' : 'available'))
// 断言全部通过后显式退出：fetch 的 keep-alive 客户端连接不参与收尾，不能拖住冒烟进程。
process.exit(0)
