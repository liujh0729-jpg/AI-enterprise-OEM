/**
 * 平台模型授权读取：心跳写入 `$DSH_HOME/awbotdsh-link/model.json`，
 * 手机拉设置时整份下发（缺 baseUrl / model 视为无效授权）。
 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { LinkStore } from '../src/platform/index.ts'
import { TaskBoard } from '../src/platform/task-board.ts'

let home = ''
let previousHome: string | undefined

beforeAll(async () => {
  previousHome = process.env.DSH_HOME
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-model-grant-'))
  process.env.DSH_HOME = home
})

afterAll(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(home, { recursive: true, force: true })
})

beforeEach(async () => {
  await rm(join(home, 'awbotdsh-link'), { recursive: true, force: true })
  await mkdir(join(home, 'awbotdsh-link'), { recursive: true })
})

async function writeGrant(grant: Record<string, unknown>): Promise<void> {
  await writeFile(join(home, 'awbotdsh-link', 'model.json'), JSON.stringify(grant), 'utf8')
}

describe('currentModelGrant', () => {
  it('心跳写入的授权按原样读取，apiKey 缺失时为空串', async () => {
    await writeGrant({ baseUrl: 'https://gw.example/v1', protocol: 'openai', apiKey: 'lk_test', model: 'gpt-test' })
    expect(await new LinkStore(new TaskBoard()).currentModelGrant()).toEqual({
      baseUrl: 'https://gw.example/v1',
      protocol: 'openai',
      apiKey: 'lk_test',
      model: 'gpt-test',
    })
    await writeGrant({ baseUrl: 'https://gw.example/v1', model: 'gpt-test' })
    expect(await new LinkStore(new TaskBoard()).currentModelGrant()).toEqual({
      baseUrl: 'https://gw.example/v1',
      protocol: '',
      apiKey: '',
      model: 'gpt-test',
    })
  })

  it('文件缺失或授权不完整时返回 null', async () => {
    expect(await new LinkStore(new TaskBoard()).currentModelGrant()).toBeNull()
    await writeGrant({ baseUrl: '  ', model: 'gpt-test' })
    expect(await new LinkStore(new TaskBoard()).currentModelGrant()).toBeNull()
    await writeGrant({ baseUrl: 'https://gw.example/v1', model: '' })
    expect(await new LinkStore(new TaskBoard()).currentModelGrant()).toBeNull()
    await writeFile(join(home, 'awbotdsh-link', 'model.json'), 'not json', 'utf8')
    expect(await new LinkStore(new TaskBoard()).currentModelGrant()).toBeNull()
  })
})
