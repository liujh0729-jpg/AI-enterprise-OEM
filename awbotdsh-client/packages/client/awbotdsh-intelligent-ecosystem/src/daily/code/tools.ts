/**
 * 编程卡片的 Agent 工具面：绑定工程、环境体检、运行/停止、日志与预览。
 * 工具链安装复用 awbotdsh_env_install；这里只读环境监测并在运行时给出缺失提示。
 */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { CodeService } from './service.ts'
import { buildRepairPrompt, repairablePluginPackages } from './self-heal.ts'
import type { ProbePlanItem } from './wechat-probe.ts'
import type { CodeRunKind } from './types.ts'

const output = {
  schema: { type: 'json' as const },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value).replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character) }],
}

function jsonValue (value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

function num (value: unknown): number {
  const parsed = Math.floor(Number(value) || 0)
  return parsed > 0 ? parsed : 0
}

function text (value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

const RUN_KINDS: CodeRunKind[] = ['install', 'dev', 'build', 'test', 'custom']

export function codeTools (service: CodeService): ToolDefinition[] {
  return [
    defineTool({
      name: 'daily_code_project',
      description: 'List, bind, create, clone or rename a local coding project for the daily-work coding card. 中文：列出已绑定工程（action=list）、列出新建模板（action=templates）、绑定本机目录（action=open）、按模板新建（action=create）、从 Git 克隆（action=clone），或重命名（action=rename，id+name）。',
      parameters: {
        action: { type: 'string' as const, enum: ['list', 'templates', 'open', 'create', 'clone', 'rename'], required: true, description: '要执行的动作。' },
        id: { type: 'number' as const, description: 'rename 时的工程 id。' },
        path: { type: 'string' as const, description: 'open/create/clone 时的本机目录绝对路径。' },
        name: { type: 'string' as const, description: '可选显示名、工程名或新名称。' },
        template: { type: 'string' as const, description: 'create 时的模板 id（来自 action=templates）。' },
        url: { type: 'string' as const, description: 'clone 时的 Git 仓库地址（http(s)、git@ 或 ssh）。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        if (args.action === 'templates') return jsonValue(service.templates())
        if (args.action === 'create') {
          const name = text(args.name)
          return jsonValue(await service.createProject({
            template: text(args.template),
            path: text(args.path),
            ...(name ? { name } : {}),
          }))
        }
        if (args.action === 'clone') {
          const name = text(args.name)
          return jsonValue(await service.cloneProject({
            url: text(args.url),
            path: text(args.path),
            ...(name ? { name } : {}),
          }))
        }
        if (args.action === 'rename') {
          return jsonValue(await service.renameProject(num(args.id), text(args.name)))
        }
        if (args.action === 'open') {
          const name = text(args.name)
          return jsonValue(await service.openProject({ path: text(args.path), ...(name ? { name } : {}) }))
        }
        return jsonValue(service.listProjects())
      },
    }),
    defineTool({
      name: 'daily_code_doctor',
      description: 'Inspect coding readiness: bound projects, detected scripts, shell capability and the programming toolchain reported by the environment monitor (Git, JDK, Android SDK/emulator, WeChat DevTools, Flutter, Node, Python). 中文：检查编程准备情况：已绑定工程、识别出的命令、终端能力，以及环境监测里的编程工具链（Git、JDK、Android SDK/模拟器、微信开发者工具、Flutter、Node、Python）。',
      parameters: {
        projectId: { type: 'number' as const, description: '可选：只检查这个工程。' },
        refresh: { type: 'boolean' as const, description: 'true 时强制重新扫描环境。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue({
        capabilities: service.capabilities(),
        ...(num(args.projectId) ? { project: service.getProject(num(args.projectId)) } : {}),
        env: await service.envItems(args.refresh === true),
      }),
    }),
    defineTool({
      name: 'daily_code_scripts',
      description: 'List runnable scripts for a bound project: every package.json script as its package-manager command, or the detected presets when there is no package.json. 中文：列出工程可运行脚本：有 package.json 时返回全部 scripts 对应的包管理器命令，否则返回识别出的预设。',
      parameters: {
        projectId: { type: 'number' as const, required: true, description: '工程 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.scripts(num(args.projectId))),
    }),
    defineTool({
      name: 'daily_code_superpowers',
      description: 'Superpowers engineering workflow for the coding card: list/read methodology skills, create and manage task plans, start tasks (optionally in an isolated Git worktree), run fresh verification evidence, complete plans only when every task is verified, and build an agent prompt. 中文：编程卡片的 Superpowers 研发流程：查看技能库、创建/更新计划与任务、开始任务（可自动建工作树）、真实运行验证命令并记录证据、全任务验证通过后才能完成计划，以及生成给 AI 的完整流程提示词。',
      parameters: {
        action: {
          type: 'string' as const,
          enum: ['skills', 'skill', 'plans', 'plan', 'create-plan', 'update-plan', 'remove-plan', 'start-task', 'update-task', 'verify-task', 'complete-plan', 'prompt'],
          required: true,
          description: '动作：skills/skill 读技能；plans/plan 读计划；create-plan/update-plan/remove-plan 管计划；start-task/update-task/verify-task/complete-plan 管任务与验证；prompt 生成 AI 提示词。',
        },
        projectId: { type: 'number' as const, description: '工程 id；除 skills/skill 外必填。' },
        id: { type: 'number' as const, description: '计划 id（update-plan/remove-plan/plan）。' },
        planId: { type: 'number' as const, description: '计划 id（start-task/update-task/verify-task/complete-plan/prompt）。' },
        taskId: { type: 'string' as const, description: '任务 id。' },
        skillId: { type: 'string' as const, description: 'skill 时的技能 id。' },
        skillIds: { type: 'array' as const, items: { type: 'string' }, description: 'prompt 时启用的技能 id 数组。' },
        title: { type: 'string' as const, description: '计划标题。' },
        goal: { type: 'string' as const, description: '计划目标。' },
        architecture: { type: 'string' as const, description: '架构说明。' },
        spec: { type: 'string' as const, description: '设计说明正文。' },
        planText: { type: 'string' as const, description: 'Markdown 计划正文；支持 ### Task N: 标题 与 - [ ] 任务清单。' },
        tasks: { type: 'array' as const, items: { type: 'object' as const, additionalProperties: true }, description: '任务数组 [{ id?, title, description?, files?, testCommand?, acceptance? }]。' },
        constraints: { type: 'array' as const, items: { type: 'string' }, description: '全局约束列表。' },
        reviewFocus: { type: 'array' as const, items: { type: 'string' }, description: '重点复查项列表。' },
        executionMode: { type: 'string' as const, enum: ['inline', 'subagent'], description: '执行方式：inline 内联执行；subagent 子代理驱动。' },
        status: { type: 'string' as const, description: '计划或任务状态。' },
        worktree: { type: 'boolean' as const, description: 'start-task 时是否自动创建隔离 Git 工作树。' },
        command: { type: 'string' as const, description: 'verify-task 时运行的验证命令；省略用任务 testCommand 或工程 test 脚本。' },
        confirm: { type: 'boolean' as const, description: 'verify-task 运行非已知脚本时必须传 true（先向用户确认）。' },
        timeoutMinutes: { type: 'number' as const, description: 'verify-task 验证超时分钟数。' },
        testCommand: { type: 'string' as const, description: 'update-task 时设置任务测试命令。' },
        description: { type: 'string' as const, description: 'update-task 时更新任务说明。' },
        acceptance: { type: 'string' as const, description: 'update-task 时更新验收标准。' },
        notes: { type: 'string' as const, description: 'update-task 时更新备注。' },
        files: { type: 'array' as const, items: { type: 'string' }, description: 'update-task 时更新涉及文件。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const projectId = num(args.projectId)
        const planId = num(args.planId) || num(args.id)
        const taskId = text(args.taskId)
        if (args.action === 'skills') return jsonValue(service.superpowersSkills())
        if (args.action === 'skill') {
          const key = text(args.skillId) || text(args.id) || (num(args.id) ? String(num(args.id)) : '')
          return jsonValue(service.superpowersSkill(key))
        }
        if (args.action === 'plans') return jsonValue(service.workflowState(projectId))
        if (args.action === 'plan') return jsonValue(service.getPlan(projectId, planId))
        if (args.action === 'create-plan') return jsonValue(await service.createPlan(projectId, args))
        if (args.action === 'update-plan') return jsonValue(await service.updatePlan(projectId, planId, args))
        if (args.action === 'remove-plan') return jsonValue(await service.removePlan(projectId, planId))
        if (args.action === 'start-task') return jsonValue(await service.startPlanTask(projectId, planId, taskId, args))
        if (args.action === 'update-task') return jsonValue(await service.updatePlanTask(projectId, planId, taskId, args))
        if (args.action === 'verify-task') return jsonValue(await service.verifyPlanTask(projectId, planId, taskId, args))
        if (args.action === 'complete-plan') return jsonValue(await service.completePlan(projectId, planId))
        return jsonValue(service.planPrompt(projectId, args))
      },
    }),
    defineTool({
      name: 'daily_code_open',
      description: 'Open a bound project folder in the OS file manager, or reveal one artifact under the project/code-artifacts directory. 中文：在系统文件管理器里打开工程目录，或定位工程目录/code-artifacts 里的一个产物。',
      parameters: {
        action: { type: 'string' as const, enum: ['folder', 'artifact'], required: true, description: 'folder 打开工程目录；artifact 定位一个产物。' },
        projectId: { type: 'number' as const, required: true, description: '工程 id。' },
        path: { type: 'string' as const, description: 'artifact 时的文件绝对路径。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(
        args.action === 'artifact'
          ? await service.revealArtifact(num(args.projectId), text(args.path))
          : await service.openFolder(num(args.projectId)),
      ),
    }),
    defineTool({
      name: 'daily_code_git',
      description: 'Read a bound project Git state (branch, latest commit, porcelain changes), read diff --stat, or initialize a repository. 中文：读取工程的 Git 状态（分支、最新提交、改动列表）、读取 diff 统计，或在工程里执行 git init；不提交、不推送。',
      parameters: {
        action: { type: 'string' as const, enum: ['status', 'diff', 'init'], required: true, description: 'status 读取状态；diff 读取改动统计；init 初始化仓库。' },
        projectId: { type: 'number' as const, required: true, description: '工程 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        if (args.action === 'init') return jsonValue(await service.gitInit(num(args.projectId)))
        if (args.action === 'diff') return jsonValue(await service.gitDiff(num(args.projectId)))
        return jsonValue(await service.gitState(num(args.projectId)))
      },
    }),
    defineTool({
      name: 'daily_code_worktree',
      description: "Create, list or remove an isolated Git worktree for a bound project so a task edits its own checkout instead of the user's own checkout. create fetches the base branch first when possible, cuts `<repo>/.awbotdsh/worktrees/<slug>` (or a sibling/custom location) on branch `awbotdsh/<slug>`, and adds the directory to .git/info/exclude (never .gitignore); list parses `git worktree list`; remove refuses a dirty worktree unless force=true and never removes the main worktree. 中文：为工程创建、列出或删除独立的 Git 工作树，让任务在自己的检出里改代码、不碰用户的主检出。create 会先尽力拉取基线分支，在 `awbotdsh/<slug>` 分支上切出 `<仓库>/.awbotdsh/worktrees/<slug>`（可配置为同级或自定义目录），并把该目录写进 `.git/info/exclude`（绝不改 .gitignore）；list 解析 `git worktree list`；remove 在工作树不干净时拒绝，除非 force=true，且永远不删主工作树。",
      parameters: {
        action: { type: 'string' as const, enum: ['create', 'list', 'remove'], required: true, description: 'create 创建工作树；list 列出工作树；remove 删除工作树。' },
        projectId: { type: 'number' as const, required: true, description: '工程 id。' },
        name: { type: 'string' as const, description: 'create 时的工作树名称（会转成 slug 与分支名）。' },
        path: { type: 'string' as const, description: 'remove 时要删除的工作树路径（来自 list）。' },
        force: { type: 'boolean' as const, description: 'remove 时强制删除有未提交改动的工作树；确认不再需要才用。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const projectId = num(args.projectId)
        if (args.action === 'remove') return jsonValue(await service.worktreeRemove(projectId, text(args.path), args.force === true))
        if (args.action === 'create') return jsonValue(await service.worktreeCreate(projectId, text(args.name)))
        return jsonValue(await service.worktreeList(projectId))
      },
    }),
    defineTool({
      name: 'daily_code_run',
      description: 'Run install/dev/build/test/custom for a bound project through the host shell. Known package.json scripts and template presets start right away; any other command is a custom command and needs confirm=true, otherwise the call returns the command and cwd it would have run and starts nothing. Every run stops after timeoutMinutes (1-480, default 120) and is marked timeout. 中文：在绑定的工程里执行安装、开发、构建、测试或自定义命令；package.json 里的已知 scripts 与模板预设命令直接启动，其它命令属于自定义命令，必须带 confirm=true，否则只返回将执行的命令与 cwd、不启动进程；单次运行最长 timeoutMinutes 分钟（1-480，默认 120），到时强制结束并把 run 标记为 timeout。输出写入本机日志，不阻塞对话；返回 runId 后可用 daily_code_log 看日志、daily_code_preview 取端口。',
      parameters: {
        projectId: { type: 'number' as const, required: true, description: '工程 id。' },
        kind: { type: 'string' as const, enum: RUN_KINDS, required: true, description: '运行类型。' },
        command: { type: 'string' as const, description: '自定义命令；省略时使用工程识别出的预设。' },
        confirm: {
          type: 'boolean' as const,
          description: '自定义命令的二次确认。English: required confirmation for a command that is not a known package.json script or template preset; pass true only after the user agreed to run exactly that command in that project. 中文：非 package.json 已知 scripts、非模板预设的命令必须带 true；先向用户确认要执行的命令与工程目录，再带 true 重试。已知 scripts 命令无需填写。',
        },
        timeoutMinutes: {
          type: 'number' as const,
          description: '最长运行分钟数，1-480，默认 120。English: maximum run length in minutes (1-480, default 120); the process is killed and the run is marked timeout when it is reached. 中文：单次运行最长分钟数（1-480，默认 120），到时强制结束并把 run 标记为 timeout。',
        },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const kind = RUN_KINDS.includes(args.kind as CodeRunKind) ? args.kind as CodeRunKind : 'custom'
        const command = text(args.command)
        return jsonValue(await service.startRun({
          projectId: num(args.projectId),
          kind,
          ...(command ? { command } : {}),
          ...(args.confirm === true ? { confirm: true } : {}),
          ...(num(args.timeoutMinutes) ? { timeoutMinutes: num(args.timeoutMinutes) } : {}),
        }))
      },
    }),
    defineTool({
      name: 'daily_code_stop',
      description: 'Stop one running coding job started by the daily-work coding card. 中文：停止编程卡片启动的一次运行（通常是开发服务器）。',
      parameters: {
        runId: { type: 'number' as const, required: true, description: '运行 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.stopRun(num(args.runId))),
    }),
    defineTool({
      name: 'daily_code_log',
      description: 'Read the tail of one coding run log. 中文：读取一次运行的日志尾部；完整日志在本机 code-logs 目录。',
      parameters: {
        runId: { type: 'number' as const, required: true, description: '运行 id。' },
        tail: { type: 'number' as const, description: '最多返回多少行，默认 80，最大 500。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.runLog(num(args.runId), num(args.tail) || 80)),
    }),
    defineTool({
      name: 'daily_code_preview',
      description: 'Return the local preview URL when a run has exposed a port, take a headless Chrome screenshot of that page, or open the live preview inside the coding workbench. 中文：运行输出里识别到本机端口后返回预览地址；screenshot=true 时用本机 Chrome/Chromium 无头截图并返回图片路径；embed=true 时把该地址送进编程工作台的内嵌实时预览，让人在面板里直接看效果。',
      parameters: {
        runId: { type: 'number' as const, required: true, description: '运行 id。' },
        screenshot: { type: 'boolean' as const, description: 'true 时截取网页截图；需要环境监测里检测到 Chrome/Chromium。' },
        embed: { type: 'boolean' as const, description: 'true 时在编程工作台内嵌预览该地址（只限本机 127.0.0.1）。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const runId = num(args.runId)
        if (args.screenshot === true) return jsonValue(await service.webScreenshot(runId))
        const preview = service.preview(runId)
        // embed=true 只是明确告诉模型：地址已可内嵌，工作台的「自动预览」会把运行中的端口直接显示出来。
        if (args.embed === true) return jsonValue({ ...preview, embedded: true, hint: '编程工作台的自动预览会显示这个本机端口；没有打开「编程」卡片时先让人打开。' })
        return jsonValue(preview)
      },
    }),
    defineTool({
      name: 'daily_code_artifacts',
      description: 'List build artifacts found under dist/build/out/target/release/coverage for a bound project, with sizes and kinds. 中文：列出工程构建目录里的可交付产物（apk/aab/zip/exe/图片等），带大小与更新时间。',
      parameters: {
        projectId: { type: 'number' as const, required: true, description: '工程 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.artifacts(num(args.projectId))),
    }),
    defineTool({
      name: 'daily_code_package',
      description: 'Package the detected build directories of a bound project into a local tar.gz and return its absolute path. 中文：把工程里检测到的构建目录打成 tar.gz（本机 code-artifacts 目录），返回绝对路径；打包前先跑一次构建。',
      parameters: {
        projectId: { type: 'number' as const, required: true, description: '工程 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.packageArtifacts(num(args.projectId))),
    }),
    defineTool({
      name: 'daily_code_wechat',
      description: 'Open a WeChat mini-program project in DevTools, read its simulator screenshot and console errors, or probe real API responses. 中文：在微信开发者工具里打开绑定的小程序工程（action=open），读取模拟器截图、页面路径与控制台错误（action=look），或在源工程上执行探测计划（action=probe）：注入 wx.request 探针、按页面触发操作并捕获真实请求与响应，结果写入 <工程>/.ai-mode-skills/probe/。look/probe 前必须先 open。',
      parameters: {
        action: { type: 'string' as const, enum: ['open', 'look', 'probe'], required: true, description: 'open 打开工程；look 截图并读错误；probe 运行时探测接口。' },
        projectId: { type: 'number' as const, required: true, description: '工程 id。' },
        page: { type: 'string' as const, description: 'look 时可指定重新进入的页面路径，如 /pages/index/index。' },
        plan: {
          type: 'array' as const,
          items: { type: 'object' as const, additionalProperties: true },
          description: 'probe 的探测计划：每条 { api_name, target_page, matchUrlIncludes?, preSteps?, trigger?, captureWaitMs?, destructive? }；trigger 步骤支持 tap/longpress/input（selector）、callMethod、request、evaluate、wait。',
        },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        if (args.action === 'look') {
          const page = text(args.page)
          return jsonValue(await service.wechatLook(num(args.projectId), page || undefined))
        }
        if (args.action === 'probe') {
          const plan = Array.isArray(args.plan) ? args.plan as ProbePlanItem[] : []
          return jsonValue(await service.wechatProbe(num(args.projectId), plan))
        }
        return jsonValue(await service.wechatOpen(num(args.projectId)))
      },
    }),
    defineTool({
      name: 'daily_code_android',
      description: 'Read or operate the Android emulator: screenshot, visible text/clickable centers, crash log, install/launch an APK, tap a center coordinate, type ASCII text, or send back/home/enter/delete. 中文：读取或操作安卓模拟器：截图、界面文字与可点坐标、闪退日志，安装并启动 APK，按中心坐标点按，输入 ASCII 文字，或发送返回/主页/回车/删除键。',
      parameters: {
        action: { type: 'string' as const, enum: ['look', 'open', 'tap', 'tapText', 'type', 'key', 'scroll', 'logs'], required: true, description: '要执行的动作。' },
        projectId: { type: 'number' as const, required: true, description: '工程 id。' },
        serial: { type: 'string' as const, description: 'look 时可指定 adb 设备序列号，如 emulator-5554。' },
        apkPath: { type: 'string' as const, description: 'open 时可指定 APK 绝对路径；省略时用工程产物里最新的 APK。' },
        x: { type: 'number' as const, description: 'tap 时的横坐标（来自 look 返回的中心点）。' },
        y: { type: 'number' as const, description: 'tap 时的纵坐标。' },
        text: { type: 'string' as const, description: 'type 时要输入的文字；tapText 时要点击的界面文字。' },
        key: { type: 'string' as const, enum: ['back', 'home', 'enter', 'delete'], description: 'key 时要发送的按键。' },
        direction: { type: 'string' as const, enum: ['up', 'down'], description: 'scroll 时的滑动方向。' },
        lines: { type: 'number' as const, description: 'logs 时返回最近多少行，默认 200，最大 500。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        if (args.action === 'open') {
          const apkPath = text(args.apkPath)
          return jsonValue(await service.androidOpen(num(args.projectId), apkPath || undefined))
        }
        if (args.action === 'tap') {
          return jsonValue(await service.androidTap(num(args.projectId), Number(args.x), Number(args.y)))
        }
        if (args.action === 'type') {
          return jsonValue(await service.androidType(num(args.projectId), text(args.text)))
        }
        if (args.action === 'key') {
          const key = ['back', 'home', 'enter', 'delete'].includes(text(args.key))
            ? text(args.key) as 'back' | 'home' | 'enter' | 'delete'
            : 'back'
          return jsonValue(await service.androidKey(num(args.projectId), key))
        }
        if (args.action === 'logs') {
          return jsonValue(await service.androidLogs(num(args.projectId), num(args.lines) || 200))
        }
        if (args.action === 'tapText') {
          return jsonValue(await service.androidTapText(num(args.projectId), text(args.text)))
        }
        if (args.action === 'scroll') {
          return jsonValue(await service.androidScroll(num(args.projectId), text(args.direction) === 'down' ? 'down' : 'up'))
        }
        const serial = text(args.serial)
        return jsonValue(await service.androidLook(num(args.projectId), serial || undefined))
      },
    }),
    defineTool({
      name: 'daily_code_ios',
      description: 'Read or operate the iOS simulator on macOS (xcrun simctl): screenshot the simulator, boot a device, install and launch a built .app, tap a coordinate, type text, press home/back or scroll. 中文：在 macOS 上读取或操作 iOS 模拟器：截图、启动模拟器、安装并打开构建出的 .app、按坐标点按、输入文字、按 home/back 键或滚动。非 macOS 会明确报错。',
      parameters: {
        action: { type: 'string' as const, enum: ['look', 'boot', 'open', 'tap', 'type', 'key', 'scroll'], required: true, description: '要执行的动作。' },
        x: { type: 'number' as const, description: 'tap 时的横坐标。' },
        y: { type: 'number' as const, description: 'tap 时的纵坐标。' },
        text: { type: 'string' as const, description: 'type 时要输入的文字。' },
        key: { type: 'string' as const, enum: ['home', 'back'], description: 'key 时发送的按键。' },
        direction: { type: 'string' as const, enum: ['up', 'down'], description: 'scroll 时的方向。' },
        appPath: { type: 'string' as const, description: 'open 时要安装的 .app 目录；省略时用工程产物里最新的 .app。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        if (args.action === 'boot') return jsonValue(await service.iosBoot())
        if (args.action === 'open') return jsonValue(await service.iosOpen(text(args.appPath)))
        if (args.action === 'tap') {
          await service.iosTap(Number(args.x), Number(args.y))
          return jsonValue(await service.iosLook())
        }
        if (args.action === 'type') {
          await service.iosType(text(args.text))
          return jsonValue(await service.iosLook())
        }
        if (args.action === 'key') {
          await service.iosKey(text(args.key) === 'back' ? 'back' : 'home')
          return jsonValue(await service.iosLook())
        }
        if (args.action === 'scroll') {
          await service.iosScroll(text(args.direction) === 'down' ? 'down' : 'up')
          return jsonValue(await service.iosLook())
        }
        return jsonValue(await service.iosLook())
      },
    }),
    defineTool({
      name: 'daily_code_self_heal',
      description: 'Self-healing MCP for the AWBotDSH client: when the client gets stuck on a bug, unknown error or non-interactive failure, use action=report to explain the problem to the user and submit the error to the platform administrator backend (automatic once the device is bound), action=diagnose to collect local diagnostics and return a Chinese explanation with actionable advice, or action=fix to ask the current Agent to repair it (repair is limited to AWBotDSH client plugins only). 中文：客户端出现 Bug、未知错误或非交互错误时使用：report 说明问题并把错误上报到平台管理员后台（设备绑定后自动提交）；diagnose 汇总本机诊断并给出问题说明与建议；fix 请求当前 Agent 自动修复，修复范围仅限 AWBotDSH 客户端插件。',
      parameters: {
        action: { type: 'string' as const, enum: ['report', 'diagnose', 'fix'], required: true, description: 'report 上报错误；diagnose 诊断说明；fix 请求 AI 修复。' },
        module: { type: 'string' as const, description: '出错的功能模块名，例如「模型设置」「编程工作台」；省略时为「客户端」。' },
        error: { type: 'string' as const, required: true, description: '错误内容或现象描述（必填）。' },
        detail: { type: 'string' as const, description: '可选：堆栈、上下文或复现步骤。' },
        projectId: { type: 'number' as const, description: '可选：关联的工程 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>, exec) => {
        const detail = text(args.detail)
        const input = {
          module: text(args.module),
          error: text(args.error),
          ...(detail ? { detail } : {}),
          ...(num(args.projectId) ? { projectId: num(args.projectId) } : {}),
        }
        if (args.action === 'report') return jsonValue(await service.selfHeal.report(input))
        if (args.action === 'diagnose') return jsonValue(await service.selfHeal.diagnose(input))
        const diagnosis = await service.selfHeal.diagnose(input)
        const pluginPackages = await repairablePluginPackages()
        const prompt = buildRepairPrompt({ module: diagnosis.module, content: diagnosis.error, detail }, diagnosis.summary, pluginPackages)
        const agent = exec.agent
        if (!agent) return jsonValue({ ok: false, message: '当前没有活动的 Agent 会话，无法自动修复', pluginPackages, prompt })
        try {
          agent.followup(createUserMessage({ content: [{ type: 'text', text: prompt }], source: { kind: 'user' } }))
          return jsonValue({ ok: true, message: '已把修复任务发送给当前 Agent', pluginPackages, prompt })
        } catch (error) {
          return jsonValue({ ok: false, message: '发送修复任务失败：' + (error instanceof Error ? error.message : String(error)), pluginPackages, prompt })
        }
      },
    }),
    defineTool({
      name: 'daily_code_apitest',
      description: 'API/UI testing framework (distilled from HttpRunner v5): write and run HTTP API test cases (JSON or YAML; steps may call host tools such as the managed Chromium browser, the model gateway, host shell, and built-in functions; assertions and variable extraction follow HttpRunner names). 中文：API/UI 测试框架（熔炼自 HttpRunner v5）：编写并运行 HTTP API 测试用例（JSON/YAML；步骤可调用宿主工具如受管 Chromium 浏览器、模型网关、宿主 shell 与内置函数；断言与变量提取沿用 HttpRunner 的名称）。action=list 列出工程下的用例文件；action=read 读取用例；action=save 保存用例（path + text）；action=run 运行用例（path 或 text，可带 variables）；action=runs 查看运行记录；action=run-detail 查看一次运行详情；action=clear-runs 清空运行记录；action=template 查看默认模板；action=remove 删除用例文件。',
      parameters: {
        action: { type: 'string' as const, enum: ['list', 'read', 'save', 'run', 'runs', 'run-detail', 'clear-runs', 'template', 'remove'], required: true, description: '要执行的动作。' },
        projectId: { type: 'number' as const, required: true, description: '工程 id（daily_code_project 可查）。' },
        path: { type: 'string' as const, description: '用例文件相对 .awbotdsh/apitest/ 的路径，例如 demo.json 或 nested/login.yaml。' },
        text: { type: 'string' as const, description: 'save/run 时的用例文本（JSON 或 YAML）。' },
        format: { type: 'string' as const, enum: ['json', 'yaml'], description: 'template 的格式；run 时可提示 text 的格式。' },
        variables: { type: 'object' as const, additionalProperties: true, description: 'run 时覆盖 / 追加的变量。' },
        runId: { type: 'number' as const, description: 'run-detail 时的运行记录 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const service_ = service.apiTest
        const projectId = num(args.projectId)
        if (projectId <= 0) throw new Error('请填写工程 id（projectId）')
        if (args.action === 'list') return jsonValue(await service_.list(projectId))
        if (args.action === 'read') return jsonValue(await service_.read(projectId, text(args.path)))
        if (args.action === 'save') return jsonValue(await service_.save(projectId, text(args.path), String(args.text ?? '')))
        if (args.action === 'remove') return jsonValue(await service_.remove(projectId, text(args.path)))
        if (args.action === 'runs') return jsonValue(await service_.runs(projectId))
        if (args.action === 'run-detail') return jsonValue(await service_.runDetail(num(args.runId)))
        if (args.action === 'clear-runs') return jsonValue(await service_.clearRuns(projectId))
        if (args.action === 'template') {
          return jsonValue(service_.template(text(args.format) === 'yaml' ? 'yaml' : 'json'))
        }
        // 默认按 run 处理：path 优先于 text。
        const path = text(args.path)
        const textValue = typeof args.text === 'string' ? args.text : ''
        if (path === '' && textValue.trim() === '') throw new Error('run 需要 path 或 text')
        const variables = args.variables !== null && typeof args.variables === 'object' && !Array.isArray(args.variables)
          ? args.variables as Record<string, unknown>
          : {}
        return jsonValue(await service_.run(projectId, {
          ...(path !== '' ? { path } : {}),
          ...(textValue.trim() !== '' ? { text: textValue } : {}),
          ...(text(args.format) !== '' ? { format: text(args.format) } : {}),
          ...(Object.keys(variables).length > 0 ? { variables } : {}),
        }))
      },
    }),
  ]
}
