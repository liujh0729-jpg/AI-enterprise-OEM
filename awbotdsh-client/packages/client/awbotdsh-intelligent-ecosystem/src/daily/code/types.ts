/**
 * 编程卡片的数据类型：绑定的本机工程、运行记录与环境监测条目。
 * 只存本机路径与命令，不保存任何凭据或源码内容。
 */

export type CodeProjectKind = 'web' | 'miniprogram' | 'android' | 'flutter' | 'ios' | 'node' | 'python' | 'unknown'

export type CodePackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun' | ''

export type CodeRunKind = 'install' | 'dev' | 'build' | 'test' | 'custom'

export type CodeRunStatus = 'running' | 'completed' | 'failed' | 'killed' | 'timeout'

export interface CodeProject {
  id: number
  name: string
  path: string
  kind: CodeProjectKind
  packageManager: CodePackageManager
  /** 可执行预设：kind → 完整命令行。 */
  scripts: Partial<Record<CodeRunKind, string>>
  createdAt: string
  updatedAt: string
  lastRunId?: number
  /** 最近执行过的自定义命令，最新在前，最多 10 条。 */
  customCommands?: string[]
  /** 微信开发者工具最近一次 auto 打开的自动化端口。 */
  devtoolsPort?: number
}

export interface CodeRun {
  id: number
  projectId: number
  kind: CodeRunKind
  command: string
  cwd: string
  status: CodeRunStatus
  exitCode: number | null
  startedAt: string
  endedAt?: string
  /** 从输出里识别到的本机端口：只用于预览，不做可达性承诺。 */
  port?: number
  logPath: string
}

/** 环境监测里与编程相关的条目（结构性复制，避免跨插件运行时依赖）。 */
export interface CodeEnvItem {
  id: string
  status: 'ok' | 'warn' | 'missing' | 'info'
  required: boolean
  version?: string
  path?: string
  detail: { zh: string; en: string }
  hint?: { zh: string; en: string }
  installable?: string
  updateUrl?: string
}

export interface CodeCapabilities {
  /** 宿主是否挂载了 shell 执行器（桌面端才有）。 */
  shell: boolean
  /** 宿主是否挂载了环境监测服务（awbotdsh-api-link）。 */
  env: boolean
}

export interface CodeState {
  projects: CodeProject[]
  runs: CodeRun[]
  env: CodeEnvItem[]
  capabilities: CodeCapabilities
}

export interface CodeArtifact {
  path: string
  name: string
  size: number
  updatedAt: string
  kind: 'apk' | 'aab' | 'zip' | 'tar' | 'exe' | 'file'
}

export interface CodeGitChange {
  status: string
  path: string
}

export interface CodeGitState {
  repo: boolean
  branch: string
  head: string
  changes: CodeGitChange[]
  error?: string
}

export type CodePlanStatus = 'draft' | 'active' | 'completed' | 'archived'

export type CodePlanTaskStatus = 'pending' | 'in_progress' | 'done' | 'blocked'

export interface CodePlanVerification {
  command: string
  passed: boolean
  exitCode: number | null
  output: string
  at: string
}

export interface CodePlanTask {
  id: string
  title: string
  description?: string
  files?: string[]
  testCommand?: string
  acceptance?: string
  status: CodePlanTaskStatus
  notes?: string
  worktreePath?: string
  verification?: CodePlanVerification
  startedAt?: string
  completedAt?: string
}

export interface CodeWorkflowPlan {
  id: number
  projectId: number
  title: string
  goal: string
  architecture?: string
  spec?: string
  constraints?: string[]
  reviewFocus?: string[]
  executionMode: 'subagent' | 'inline'
  status: CodePlanStatus
  tasks: CodePlanTask[]
  createdAt: string
  updatedAt: string
}
