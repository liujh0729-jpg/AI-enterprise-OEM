import type { Entry, Job } from './types.js'

export function allProjects(entries: Iterable<Entry>, registered: string[] = []) {
  return [...new Set([...registered, ...[...entries].map(entry => entry.project)].filter(Boolean))].sort()
}

/** 项目注册表只接受非空、≤200 字符且不含控制字符的名称，返回去除首尾空白后的名称。 */
export function projectName(value: unknown) {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!name) throw new Error('请填写项目名称')
  if ([...name].length > 200) throw new Error('项目名称不能超过 200 个字符')
  if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) throw new Error('项目名称不能包含控制字符')
  return name
}

export function jobPage(jobs: Job[], offset = 0, limit = 50) {
  const start = Math.max(0, Math.floor(offset || 0))
  const size = Math.max(1, Math.min(100, Math.floor(limit || 50)))
  return { items: jobs.slice(start, start + size), total: jobs.length, offset: start, limit: size }
}
