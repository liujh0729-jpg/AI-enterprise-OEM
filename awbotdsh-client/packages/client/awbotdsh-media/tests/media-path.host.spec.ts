import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CreationService } from '../src/service.js'
import { createProject, projectDir } from '../src/store.js'
import type { DramaSettings } from '../src/types.js'

let workspaceDir = ''

beforeEach(async () => {
  workspaceDir = await mkdtemp(join(tmpdir(), 'awbotdsh-media-media-'))
})

afterEach(async () => {
  await rm(workspaceDir, { recursive: true, force: true })
})

function service(): CreationService {
  return Object.assign(Object.create(CreationService.prototype) as CreationService, {
    settings: { workspaceDir } as DramaSettings,
  })
}

describe('drama media path confinement', () => {
  it('resolves a sanitized project id to the same directory used by project storage', async () => {
    const project = await createProject(workspaceDir, {
      id: '../outside',
      title: 'Path project',
      source: '',
      aspectRatio: '9:16',
      targetEpisodes: 1,
      targetBeats: 1,
    })
    const file = join(projectDir(workspaceDir, project.id), 'frame.png')
    await writeFile(file, 'frame')

    await expect(service().mediaFilePath('../outside', 'frame.png')).resolves.toBe(await realpath(file))
  })

  it.each(['../secret.txt', '/secret.txt'])('rejects media path %j outside the project', async (relative) => {
    const project = await createProject(workspaceDir, {
      id: 'project',
      title: 'Path project',
      source: '',
      aspectRatio: '9:16',
      targetEpisodes: 1,
      targetBeats: 1,
    })
    await writeFile(join(workspaceDir, 'secret.txt'), 'secret')

    await expect(service().mediaFilePath(project.id, relative)).rejects.toThrow('媒体路径越界')
  })

  it('rejects a project-internal junction that resolves outside the project', async () => {
    const project = await createProject(workspaceDir, {
      id: 'project',
      title: 'Path project',
      source: '',
      aspectRatio: '9:16',
      targetEpisodes: 1,
      targetBeats: 1,
    })
    const outside = join(workspaceDir, 'outside')
    await mkdir(outside)
    await writeFile(join(outside, 'secret.txt'), 'secret')
    await symlink(outside, join(projectDir(workspaceDir, project.id), 'linked'), 'junction')

    await expect(service().mediaFilePath(project.id, 'linked/secret.txt')).rejects.toThrow('媒体路径越界')
  })
})
