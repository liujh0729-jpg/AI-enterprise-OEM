/**
 * 编程卡片的本地存储：工程与运行记录放在 code.json，运行日志单独落在 code-logs/。
 * 一个文件、串行写事务；源码不进本存储，只保存用户绑定的目录路径。
 */
import { mkdir, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { pluginRoot } from '../../settings.ts'
import { JsonDatabase } from '../../shared/json-database.ts'
import type { CodePackageManager, CodeProject, CodeProjectKind, CodeRun, CodeRunKind, CodeRunStatus } from './types.ts'

interface CodeDb {
  version: 1
  nextProjectId: number
  nextRunId: number
  projects: CodeProject[]
  runs: CodeRun[]
}

const MAX_RUNS = 200

function emptyDb (): CodeDb {
  return { version: 1, nextProjectId: 1, nextRunId: 1, projects: [], runs: [] }
}

function normalize (raw: unknown): CodeDb {
  const base = emptyDb()
  if (!raw || typeof raw !== 'object') return base
  const input = raw as Partial<CodeDb>
  return {
    version: 1,
    nextProjectId: Math.max(Number(input.nextProjectId) || 1, 1),
    nextRunId: Math.max(Number(input.nextRunId) || 1, 1),
    projects: Array.isArray(input.projects) ? input.projects : [],
    runs: Array.isArray(input.runs) ? input.runs : [],
  }
}

/** 上次进程中断的运行记录恢复成失败，避免永远停在 running。 */
function recoverInterrupted (db: CodeDb): boolean {
  let recovered = false
  for (const run of db.runs) {
    if (run.status !== 'running') continue
    run.status = 'failed'
    run.exitCode = null
    run.endedAt = run.endedAt ?? new Date().toISOString()
    recovered = true
  }
  return recovered
}

export interface ProjectInput {
  name: string
  path: string
  kind: CodeProjectKind
  packageManager: CodePackageManager
  scripts: Partial<Record<CodeRunKind, string>>
}

export interface RunInput {
  projectId: number
  kind: CodeRunKind
  command: string
  cwd: string
}

export class CodeStore {
  private readonly db: JsonDatabase<CodeDb>

  constructor (
    file: string = join(pluginRoot(), 'code.json'),
    private readonly logs: string = join(pluginRoot(), 'code-logs'),
  ) {
    this.db = new JsonDatabase<CodeDb>({
      file,
      label: '编程卡片存储',
      empty: emptyDb,
      normalize,
      afterLoad: recoverInterrupted,
      // 损坏文件改名留档，随后以空库继续，避免用户数据被静默覆盖
      onCorrupt: async () => {
        await rename(file, `${file}.corrupt-${Date.now()}`).catch(() => undefined)
      },
    })
  }

  logFile (runId: number): string {
    return join(this.logs, `run-${runId}.log`)
  }

  init (): Promise<void> {
    return this.db.init()
  }

  listProjects (): CodeProject[] {
    return structuredClone(this.db.get().projects).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  getProject (id: number): CodeProject {
    const found = this.db.get().projects.find(project => project.id === id)
    if (!found) throw new Error(`编程工程 #${id} 不存在`)
    return structuredClone(found)
  }

  findByPath (path: string): CodeProject | undefined {
    const key = pathKey(path)
    const found = this.db.get().projects.find(project => pathKey(project.path) === key)
    return found ? structuredClone(found) : undefined
  }

  upsertProject (input: ProjectInput): Promise<CodeProject> {
    return this.db.mutate((db) => {
      const now = new Date().toISOString()
      const key = pathKey(input.path)
      const existing = db.projects.find(project => pathKey(project.path) === key)
      if (existing) {
        existing.name = input.name
        existing.kind = input.kind
        existing.packageManager = input.packageManager
        existing.scripts = input.scripts
        existing.updatedAt = now
        return structuredClone(existing)
      }
      const project: CodeProject = {
        id: db.nextProjectId++,
        name: input.name,
        path: input.path,
        kind: input.kind,
        packageManager: input.packageManager,
        scripts: input.scripts,
        createdAt: now,
        updatedAt: now,
      }
      db.projects.push(project)
      return structuredClone(project)
    })
  }

  removeProject (id: number): Promise<{ removed: boolean }> {
    return this.db.mutate((db) => {
      const before = db.projects.length
      db.projects = db.projects.filter(project => project.id !== id)
      db.runs = db.runs.filter(run => run.projectId !== id)
      return { removed: db.projects.length !== before }
    })
  }

  renameProject (id: number, name: string): Promise<CodeProject> {
    return this.db.mutate((db) => {
      const found = db.projects.find(project => project.id === id)
      if (!found) throw new Error(`编程工程 #${id} 不存在`)
      found.name = name
      found.updatedAt = new Date().toISOString()
      return structuredClone(found)
    })
  }

  listRuns (projectId?: number, limit = 30): CodeRun[] {
    const runs = this.db.get().runs
      .filter(run => projectId === undefined || run.projectId === projectId)
      .slice()
      .sort((a, b) => b.id - a.id)
      .slice(0, Math.max(1, limit))
    return structuredClone(runs)
  }

  getRun (id: number): CodeRun {
    const found = this.db.get().runs.find(run => run.id === id)
    if (!found) throw new Error(`运行记录 #${id} 不存在`)
    return structuredClone(found)
  }

  addRun (input: RunInput): Promise<CodeRun> {
    return this.db.mutate((db) => {
      const id = db.nextRunId++
      const run: CodeRun = {
        id,
        projectId: input.projectId,
        kind: input.kind,
        command: input.command,
        cwd: input.cwd,
        status: 'running',
        exitCode: null,
        startedAt: new Date().toISOString(),
        logPath: this.logFile(id),
      }
      db.runs.push(run)
      const project = db.projects.find(item => item.id === input.projectId)
      if (project) {
        project.lastRunId = id
        project.updatedAt = run.startedAt
      }
      if (db.runs.length > MAX_RUNS) {
        const keep = new Set(db.runs.slice().sort((a, b) => b.id - a.id).slice(0, MAX_RUNS).map(run => run.id))
        db.runs = db.runs.filter(item => keep.has(item.id))
      }
      return structuredClone(run)
    })
  }

  updateRun (id: number, patch: Partial<Pick<CodeRun, 'status' | 'exitCode' | 'endedAt' | 'port'>>): Promise<CodeRun> {
    return this.db.mutate((db) => {
      const found = db.runs.find(run => run.id === id)
      if (!found) throw new Error(`运行记录 #${id} 不存在`)
      Object.assign(found, patch)
      return structuredClone(found)
    })
  }

  setDevtoolsPort (id: number, port: number): Promise<CodeProject> {
    return this.db.mutate((db) => {
      const found = db.projects.find(project => project.id === id)
      if (!found) throw new Error(`编程工程 #${id} 不存在`)
      found.devtoolsPort = port
      return structuredClone(found)
    })
  }

  rememberCommand (id: number, command: string): Promise<void> {
    return this.db.mutate((db) => {
      const found = db.projects.find(project => project.id === id)
      if (!found) return
      const history = (found.customCommands ?? []).filter(item => item !== command)
      found.customCommands = [command, ...history].slice(0, 10)
    })
  }

  async logDir (): Promise<string> {
    await mkdir(this.logs, { recursive: true })
    return this.logs
  }
}

/** Windows 路径大小写不敏感；其余平台保持原样。 */
function pathKey (path: string): string {
  const normalized = path.replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

export type { CodeRunStatus }
