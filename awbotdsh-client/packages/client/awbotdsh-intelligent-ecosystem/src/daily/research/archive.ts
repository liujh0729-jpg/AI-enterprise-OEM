/**
 * 归档：按 Hyra 约定把项目结果打包到 result/：
 * README.md、solution.json、manuscript.tex、paper.md、code/、artifacts/。
 * 只写项目自己的 result/ 目录，重复归档覆盖同名文件。
 */
import { cp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ResearchProject } from './types.ts'

export interface ArchiveResult {
  /** result/ 目录的绝对路径。 */
  path: string
  /** 本次写出的文件（相对 result/）。 */
  files: string[]
}

/** 论文 Markdown 全文：标题、元信息、逐章正文。 */
export function paperMarkdown(project: ResearchProject): string {
  const header = [
    `# ${project.title}`,
    '',
    `- 领域：${project.field}`,
    `- 类型：${project.kind}`,
    `- 目标：${project.goal}`,
    project.review ? `- 自检评分：${project.review.score}` : '',
    '',
  ].filter(line => line !== '')
  const body = project.sections.flatMap(section => [
    `${'#'.repeat(Math.min(6, section.level + 1))} ${section.title}`,
    '',
    section.content || '（本节尚未生成）',
    '',
  ])
  return [...header, ...body].join('\n')
}

/** 转义 LaTeX 特殊字符：正文按纯文本嵌入。 */
export function escapeTex(value: string): string {
  return value.replace(/([\\{}%$&#_^~])/g, (_match, char: string) => {
    if (char === '\\') return '\\textbackslash{}'
    if (char === '~') return '\\textasciitilde{}'
    if (char === '^') return '\\textasciicircum{}'
    return `\\${char}`
  })
}

/** 论文 LaTeX 全文（ctexart，可直接 xelatex 编译）。 */
export function paperTex(project: ResearchProject): string {
  const body = project.sections.map(section => {
    const command = section.level <= 1 ? 'section' : section.level === 2 ? 'subsection' : 'subsubsection'
    return `\\${command}{${escapeTex(section.title)}}\n\n${escapeTex(section.content || '（本节尚未生成）')}\n`
  })
  return [
    '\\documentclass[UTF8,a4paper,12pt]{ctexart}',
    '\\usepackage{amsmath,amssymb,graphicx,hyperref}',
    `\\title{${escapeTex(project.title)}}`,
    `\\author{${escapeTex(project.field)} · AI 科研}`,
    '\\date{\\today}',
    '\\begin{document}',
    '\\maketitle',
    `\\begin{abstract}\n${escapeTex(project.goal)}\n\\end{abstract}`,
    ...body,
    '\\end{document}',
    '',
  ].join('\n')
}

/** solution.json：项目结构化快照，供下游复现实验与二次加工。 */
export function solutionJson(project: ResearchProject): string {
  return `${JSON.stringify({
    schemaVersion: 1,
    id: project.id,
    title: project.title,
    field: project.field,
    goal: project.goal,
    kind: project.kind,
    model: project.model,
    outlineConfirmed: project.outlineConfirmed,
    literature: project.literature.map(({ picked, title, url, source }) => ({ picked, title, url, source })),
    sections: project.sections.map(({ title, level, status, content }) => ({ title, level, status, content })),
    experiments: project.experiments.map(({ id, title, command, status, exitCode, artifacts }) => ({ id, title, command, status, exitCode, artifacts })),
    review: project.review,
    archivedAt: new Date().toISOString(),
  }, null, 2)}\n`
}

/** README.md：一页看清项目背景、结论与目录说明。 */
export function archiveReadme(project: ResearchProject): string {
  const done = project.sections.filter(section => section.status === 'done').length
  const runs = project.experiments.filter(run => run.status === 'done').length
  return [
    `# ${project.title}`,
    '',
    `- 领域：${project.field}`,
    `- 类型：${project.kind}`,
    `- 目标：${project.goal}`,
    `- 章节：${done}/${project.sections.length} 已完成`,
    `- 实验：${runs}/${project.experiments.length} 运行成功`,
    project.review ? `- 自检评分：${project.review.score}（${project.review.summary || '无总体评价'}）` : '- 自检评分：未审阅',
    '',
    '## 目录',
    '',
    '- `paper.md` / `manuscript.tex`：论文全文（Markdown / LaTeX）',
    '- `solution.json`：项目结构化快照（大纲、文献、实验、审阅）',
    '- `code/`：实验脚本（experiments/<id>/main.py）',
    '- `artifacts/`：实验产物（按实验 id 分目录）',
    '',
    project.review?.items.length
      ? ['## 自检项', '', ...project.review.items.map(item => `- ${item.ok ? '[通过]' : '[待改]'} ${item.key}：${item.note || '无说明'}`), ''].join('\n')
      : '',
  ].filter(part => part !== '').join('\n')
}

/**
 * 写归档目录。
 * @param resultDir - 项目工作区的 result/ 目录。
 * @returns 归档路径与文件清单。
 */
export async function writeArchive(project: ResearchProject, resultDir: string): Promise<ArchiveResult> {
  await rm(resultDir, { recursive: true, force: true })
  await mkdir(resultDir, { recursive: true })
  const files = ['README.md', 'solution.json', 'manuscript.tex', 'paper.md']
  await writeFile(join(resultDir, 'README.md'), archiveReadme(project), 'utf8')
  await writeFile(join(resultDir, 'solution.json'), solutionJson(project), 'utf8')
  await writeFile(join(resultDir, 'manuscript.tex'), paperTex(project), 'utf8')
  await writeFile(join(resultDir, 'paper.md'), paperMarkdown(project), 'utf8')
  const codeDir = join(resultDir, 'code')
  await mkdir(codeDir, { recursive: true })
  for (const run of project.experiments) {
    if (!run.script) continue
    await writeFile(join(codeDir, `${run.id}.py`), run.script, 'utf8')
  }
  files.push('code/')
  const artifactsDir = join(resultDir, 'artifacts')
  await mkdir(artifactsDir, { recursive: true })
  for (const run of project.experiments) {
    if (!run.artifacts.length) continue
    const source = join(project.workspace, 'artifacts', run.id)
    const target = join(artifactsDir, run.id)
    await cp(source, target, { recursive: true, force: true }).catch(() => undefined)
  }
  files.push('artifacts/')
  const code = await readdir(codeDir).catch(() => [])
  files.push(...code.map(name => `code/${name}`))
  return { path: resultDir, files }
}
