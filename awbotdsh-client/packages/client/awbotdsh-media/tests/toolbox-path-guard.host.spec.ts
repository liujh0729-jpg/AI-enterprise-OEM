/**
 * 工具运行时的路径与链接边界：`read` / `absolute` / `probe` / 上传记录都来自 agent 参数，
 * 不能让 `..`、绝对路径或 `-` 开头的链接逃出项目目录或变成 yt-dlp 选项。
 */
import type { Context } from '@deepseek-ai/cordis'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { createToolRun } from '../src/toolbox/run.js'
import { uploads } from '../src/toolbox/impl/shared.js'
import { defaultSettings } from '../src/settings.js'

function run() {
  const ctx = {
    llm: {},
    agentDefaultModel: { currentSelection: () => ({ provider: 'host', model: 'deepseek-v4' }) },
    get: () => undefined,
  } as unknown as Context
  return createToolRun({
    ctx,
    workspaceDir: join(tmpdir(), 'drama-tool-path-guard'),
    projectId: 'project',
    settings: defaultSettings(),
    llm: {} as never,
    signal: new AbortController().signal,
    progress() {},
    log() {},
  })
}

describe('ToolRun path containment', () => {
  it('resolves project-relative paths under the project root', () => {
    const tool = run()
    expect(tool.absolute('toolbox/assets/a.mp4').replace(/\\/g, '/')).toContain('/project/toolbox/assets/a.mp4')
  })

  it('rejects parent traversal and absolute paths before joining', () => {
    const tool = run()
    expect(() => tool.absolute('../../secret.txt')).toThrow(/越出允许的根目录/)
    expect(() => tool.absolute('toolbox/../../../secret.txt')).toThrow(/越出允许的根目录/)
    expect(() => tool.absolute('C:/Windows/win.ini')).toThrow(/必须是相对路径/)
    expect(() => tool.absolute('/etc/passwd')).toThrow(/必须是相对路径/)
    // read 在 join 之前同步校验，越界直接抛错，不会去读文件。
    expect(() => tool.read('../../secret.txt')).toThrow(/越出允许的根目录/)
  })

  it('rejects a media link that would become a yt-dlp option', async () => {
    const tool = run()
    await expect(tool.fetchMedia('--exec=touch pwned', 'x.mp4')).rejects.toThrow(/https?:\/\//)
    await expect(tool.fetchMedia('file:///etc/passwd', 'x.mp4')).rejects.toThrow(/https?:\/\//)
  })
})

describe('upload records', () => {
  it('keeps ordinary project-relative uploads', () => {
    expect(uploads([{ relative: 'toolbox/uploads/a.mp4', name: 'a.mp4' }])).toEqual([
      { relative: 'toolbox/uploads/a.mp4', name: 'a.mp4', url: '' },
    ])
  })

  it('rejects absolute and escaping upload paths', () => {
    expect(() => uploads([{ relative: '../../outside.mp4' }])).toThrow(/越出项目目录/)
    expect(() => uploads([{ relative: 'C:/Windows/win.ini' }])).toThrow(/越出项目目录/)
    expect(() => uploads([{ relative: 'toolbox/../../x.mp4' }])).toThrow(/越出项目目录/)
  })
})
