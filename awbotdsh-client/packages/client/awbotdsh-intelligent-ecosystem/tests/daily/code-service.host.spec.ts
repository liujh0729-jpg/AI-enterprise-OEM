import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTree } from '../helpers/cleanup.host.ts'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CodeService, type CodeEnvProvider, type CodeExecutor } from '../../src/daily/code/service.ts'
import { CodeStore } from '../../src/daily/code/store.ts'
import { parseAdbDevices, parseUiXml } from '../../src/daily/code/android.ts'

let dir = ''
let service: CodeService
let executor: FakeExecutor
let previousHome: string | undefined

class FakeExecutor implements CodeExecutor {
  starts: Array<{ command: string; cwd: string; env?: Record<string, string> }> = []

  async start (input: { command: string; cwd: string; env?: Record<string, string>; onData: (chunk: string) => void }) {
    this.starts.push({ command: input.command, cwd: input.cwd, ...(input.env ? { env: input.env } : {}) })
    let finish: (value: { exitCode: number | null }) => void = () => undefined
    const done = new Promise<{ exitCode: number | null }>((resolve) => { finish = resolve })
    const failing = input.command.includes('fail-verify')
    setTimeout(() => {
      input.onData(failing ? 'Test failed\n' : 'VITE ready\n  Local: http://localhost:5173/\n')
      finish({ exitCode: failing ? 1 : 0 })
    }, 20)
    return { kill: () => { finish({ exitCode: null }); return true }, done }
  }
}

const env: CodeEnvProvider = {
  scan: async () => ({
    items: [
      { id: 'code-git', status: 'ok', required: false, version: '2.47.0', detail: { zh: 'Git', en: 'Git' } },
      { id: 'unrelated', status: 'ok', required: false, detail: { zh: '其它', en: 'other' } },
    ],
  }),
  install: async () => ({ result: { id: 'code-git' }, report: { items: [] } }),
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daily-code-'))
  previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  const project = join(dir, 'shop')
  await mkdir(join(project, 'dist'), { recursive: true })
  await writeFile(join(project, 'dist', 'app.apk'), 'apk', 'utf8')
  await writeFile(join(project, 'package.json'), JSON.stringify({
    name: 'shop-web',
    scripts: { dev: 'vite', build: 'vite build', test: 'vitest' },
  }), 'utf8')
  await writeFile(join(project, 'vite.config.ts'), 'export default {}\n', 'utf8')
  executor = new FakeExecutor()
  service = new CodeService({
    executor,
    env,
    store: new CodeStore(join(dir, 'code.json'), join(dir, 'logs')),
  })
  await service.init()
})

afterEach(async () => {
  service.dispose()
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      await removeTree(dir)
      break
    } catch {
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  }
})

describe('coding card service', () => {
  it('binds a web project, detects scripts and runs dev with a preview port', async () => {
    const project = await service.openProject({ path: join(dir, 'shop') })
    expect(project.kind).toBe('web')
    expect(project.packageManager).toBe('npm')
    expect(project.scripts.dev).toBe('npm run dev')
    expect(project.scripts.build).toBe('npm run build')

    const run = await service.startRun({ projectId: project.id, kind: 'dev' })
    expect(run.status).toBe('running')
    expect(executor.starts[0]?.command).toBe('npm run dev')
    expect(executor.starts[0]?.cwd).toBe(project.path)

    await new Promise(resolve => setTimeout(resolve, 80))
    const done = service.listRuns(project.id)[0]
    expect(done?.status).toBe('completed')
    expect(done?.exitCode).toBe(0)
    expect(done?.port).toBe(5173)
    expect(service.preview(done!.id).url).toBe('http://127.0.0.1:5173')

    const log = await service.runLog(done!.id, 20)
    expect(log.text).toContain('http://localhost:5173')
  })

  it('stops a running job and records the killed status', async () => {
    const project = await service.openProject({ path: join(dir, 'shop') })
    const run = await service.startRun({ projectId: project.id, kind: 'custom', command: 'npm run dev -- --host' })
    const stopped = await service.stopRun(run.id)
    expect(stopped.status).toBe('killed')
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(service.listRuns(project.id)[0]?.status).toBe('killed')
  })

  it('rejects a run without a command and filters the environment report', async () => {
    const project = await service.openProject({ path: join(dir, 'shop') })
    await expect(service.startRun({ projectId: project.id, kind: 'custom' })).rejects.toThrow(/没有可用的/)
    const items = await service.envItems(true)
    expect(items.map(item => item.id)).toEqual(['code-git'])
    expect(items[0]?.version).toBe('2.47.0')
  })

  it('lists build artifacts and packages them into a local tar.gz', async () => {
    const project = await service.openProject({ path: join(dir, 'shop') })
    const artifacts = await service.artifacts(project.id)
    expect(artifacts[0]).toMatchObject({ name: 'app.apk', kind: 'apk' })
    const packed = await service.packageArtifacts(project.id)
    expect(packed.path).toContain('code-artifacts')
    expect(packed.path.endsWith('.tar.gz')).toBe(true)
    expect(executor.starts.some(start => start.command.includes('tar -czf'))).toBe(true)
  })

  it('parses adb devices and uiautomator layout for Android look', () => {
    expect(parseAdbDevices('List of devices attached\nemulator-5554\tdevice\n')).toEqual(['emulator-5554'])
    const ui = parseUiXml('<hierarchy><node text="登录" bounds="[0,0][100,100]" clickable="true"/><node content-desc="关闭" bounds="[200,200][300,300]" clickable="false"/></hierarchy>')
    expect(ui[0]).toContain('登录')
    expect(ui[0]).toContain('(50,50)')
    expect(ui[0]).toContain('可点')
    expect(ui[1]).toContain('关闭')
  })

  it('exposes reverse MCP state and builds a task prompt from the bound project', async () => {
    const project = await service.openProject({ path: join(dir, 'shop') })
    const state = await service.reverseState()
    expect(state.managerAvailable).toBe(false)
    expect(typeof state.command).toBe('string')
    const result = service.reversePrompt({ projectId: project.id, question: '登录流程', mode: 'android' })
    expect(result.targetPath).toBe(project.path)
    expect(result.mode).toBe('android')
    expect(result.prompt).toContain('登录流程')
    expect(result.prompt).toContain('inspect_android_package')
    expect(result.prompt).toContain('尚未就绪')
    expect(() => service.reversePrompt({})).toThrow(/逆向目标/)
  })

  it('lists templates and creates a new project from a template', async () => {
    expect(service.templates().map(item => item.id)).toEqual(expect.arrayContaining([
      'web-static', 'node-http', 'python-cli', 'wechat-miniprogram',
    ]))
    const created = await service.createProject({ template: 'web-static', path: join(dir, 'newapp'), name: 'My App' })
    expect(created.template).toBe('web-static')
    expect(created.project.kind).toBe('web')
    expect(created.project.name).toBe('My App')
  })

  it('renames a project and clones a repository into a new project', async () => {
    const project = await service.openProject({ path: join(dir, 'shop') })
    const renamed = await service.renameProject(project.id, '  新名字  ')
    expect(renamed.name).toBe('新名字')

    const clonedPath = join(dir, 'cloned')
    await mkdir(clonedPath, { recursive: true })
    await writeFile(join(clonedPath, 'package.json'), JSON.stringify({ name: 'cloned-app', scripts: { dev: 'vite' } }), 'utf8')
    const cloned = await service.cloneProject({ url: 'https://example.com/repo.git', path: clonedPath, name: 'Cloned' })
    expect(cloned.project.name).toBe('Cloned')
    expect(executor.starts.some(start => start.command.includes('git clone --depth 1'))).toBe(true)
    await expect(service.cloneProject({ url: 'file:///bad', path: join(dir, 'bad') })).rejects.toThrow(/git@ 或 ssh/)
  })

  it('lists every package.json script with its package-manager command', async () => {
    const project = await service.openProject({ path: join(dir, 'shop') })
    const scripts = await service.scripts(project.id)
    expect(scripts.map(item => item.name)).toEqual(expect.arrayContaining(['dev', 'build', 'test']))
    expect(scripts.find(item => item.name === 'dev')?.command).toBe('npm run dev')
  })

  it('remembers recent custom commands per project', async () => {
    const project = await service.openProject({ path: join(dir, 'shop') })
    // 自定义命令先要二次确认：未确认时既不启动进程，也不进最近命令
    const started = executor.starts.length
    await expect(service.startRun({ projectId: project.id, kind: 'custom', command: 'npm run lint' }))
      .rejects.toThrow('自定义命令需要二次确认')
    expect(executor.starts).toHaveLength(started)
    expect(service.getProject(project.id).customCommands ?? []).not.toContain('npm run lint')
    await service.startRun({ projectId: project.id, kind: 'custom', command: 'npm run lint', confirm: true })
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(service.getProject(project.id).customCommands).toContain('npm run lint')
  })

  it('melts Superpowers workflow: skills, markdown plans, worktree start and verification gates', async () => {
    const project = await service.openProject({ path: join(dir, 'shop') })
    expect(service.superpowersSkills().map(skill => skill.id)).toEqual(expect.arrayContaining([
      'using-superpowers', 'brainstorming', 'writing-plans', 'test-driven-development',
      'systematic-debugging', 'verification-before-completion', 'using-git-worktrees',
    ]))
    expect(service.superpowersSkill('test-driven-development').content).toContain('RED')

    const plan = await service.createPlan(project.id, {
      title: '登录功能',
      goal: '实现登录并保证测试通过',
      planText: [
        '### Task 1: 先写测试',
        '- Create: tests/login.test.ts',
        '- [ ] 先写失败测试',
        'Run: npm test',
        '',
        '### Task 2: 实现登录',
        '- Modify: src/login.ts',
        '- [ ] 最小实现并通过测试',
        'Run: npm test',
      ].join('\n'),
      constraints: ['不引入新依赖'],
      reviewFocus: ['空密码输入'],
      executionMode: 'inline',
    })
    expect(plan.status).toBe('draft')
    expect(plan.tasks).toHaveLength(2)
    expect(plan.tasks[0]).toMatchObject({ title: '先写测试', testCommand: 'npm test' })
    expect(plan.tasks[0]?.files).toEqual(['tests/login.test.ts'])

    const started = await service.startPlanTask(project.id, plan.id, 'task-1')
    expect(started.plan.status).toBe('active')
    expect(started.task.status).toBe('in_progress')

    const failedCheck = await service.verifyPlanTask(project.id, plan.id, 'task-1', { command: 'npm run fail-verify', confirm: true })
    expect(failedCheck.verification.passed).toBe(false)
    expect(failedCheck.task.status).toBe('in_progress')
    await expect(service.completePlan(project.id, plan.id)).rejects.toThrow(/阻塞项/)

    const passedCheck = await service.verifyPlanTask(project.id, plan.id, 'task-1', { command: 'npm test' })
    expect(passedCheck.verification.passed).toBe(true)
    expect(passedCheck.verification.exitCode).toBe(0)
    expect(passedCheck.task.status).toBe('done')
    expect(passedCheck.task.completedAt).toBeTruthy()

    await service.startPlanTask(project.id, plan.id, 'task-2')
    await expect(service.verifyPlanTask(project.id, plan.id, 'task-2', { command: 'npm run custom-check' }))
      .rejects.toThrow(/二次确认/)
    await service.verifyPlanTask(project.id, plan.id, 'task-2', { command: 'npm run custom-check', confirm: true })
    const completed = await service.completePlan(project.id, plan.id)
    expect(completed.status).toBe('completed')

    const prompt = service.planPrompt(project.id, { planId: plan.id, skillIds: ['test-driven-development'] })
    expect(prompt.prompt).toContain('登录功能')
    expect(prompt.prompt).toContain('失败的测试')
    expect(prompt.prompt).toContain('task-1')
    expect(prompt.prompt).toContain('verify-task')
  })
})
