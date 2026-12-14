/**
 * 设备绑定的来源优先级：awbotdsh-api-link 的 awbotdshLink 服务是权威来源，
 * 只有服务缺失（旧版本、未启用）时才读 link.json。
 *
 * 服务不是绕过校验的捷径：服务给出的明文 http 非回环地址同样被剥掉令牌，
 * 判定与文件来源共用同一处 normalizeBaseUrl。
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readDeviceBinding, useLinkServiceScope, type LinkServiceScope } from '../../src/knowledge/device-binding.ts'
import { OnlineKb } from '../../src/knowledge/online-kb.ts'

let home = ''
let previousHome: string | undefined
let installed: (() => void) | undefined

/** 假宿主作用域：只认 awbotdshLink，其它服务名一律当作没有。 */
function scopeOf (service: unknown): LinkServiceScope {
  return { get: (name: string) => (name === 'awbotdshLink' ? service : undefined) }
}

/** 文件里放一份与任何用例的服务值都不同的档案：读到它说明降级去了文件。 */
async function bindFile (payload: unknown): Promise<void> {
  await mkdir(join(home, 'awbotdsh-link'), { recursive: true })
  await writeFile(join(home, 'awbotdsh-link', 'link.json'), JSON.stringify(payload), 'utf8')
}

beforeEach(async () => {
  previousHome = process.env.DSH_HOME
  home = await mkdtemp(join(tmpdir(), 'device-binding-service-'))
  process.env.DSH_HOME = home
})

afterEach(async () => {
  installed?.()
  installed = undefined
  process.env.DSH_HOME = previousHome
  await rm(home, { recursive: true, force: true })
})

describe('设备绑定优先取宿主服务', () => {
  it('服务存在时不读 link.json，按服务返回当前绑定', async () => {
    await bindFile({ baseUrl: 'https://file.example.com', userToken: 'file-token', token: 'file-host' })
    const binding = await readDeviceBinding(scopeOf({
      current: () => ({
        baseUrl: 'https://svc.example.com/', username: 'ops', userToken: 'svc-token', hostToken: 'svc-host', siteName: '服务站点',
      }),
    }))
    expect(binding).toEqual({
      baseUrl: 'https://svc.example.com',
      userToken: 'svc-token',
      username: 'ops',
      siteName: '服务站点',
      hostToken: 'svc-host',
    })
  })

  it('服务方法读自己的 this 时仍能取到档案', async () => {
    class FakeLink {
      constructor (private readonly token: string) {}
      current (): unknown {
        return { baseUrl: 'https://svc.example.com', userToken: this.token }
      }
    }
    const binding = await readDeviceBinding(scopeOf(new FakeLink('svc-token')))
    expect(binding).toMatchObject({ baseUrl: 'https://svc.example.com', userToken: 'svc-token' })
  })

  it('服务返回未绑定时不回落到文件：刚解绑的账号不能从旧档案里复活', async () => {
    await bindFile({ baseUrl: 'https://file.example.com', userToken: 'file-token' })
    const binding = await readDeviceBinding(scopeOf({ current: () => null }))
    expect(binding).toEqual({ baseUrl: '', userToken: '', username: '', siteName: '', hostToken: '' })
  })

  it('服务返回非对象按未绑定处理', async () => {
    await bindFile({ baseUrl: 'https://file.example.com', userToken: 'file-token' })
    expect(await readDeviceBinding(scopeOf({ current: () => 'not-a-binding' }))).toEqual({
      baseUrl: '', userToken: '', username: '', siteName: '', hostToken: '',
    })
  })

  it('服务给出的明文 http 非回环地址仍然剥掉令牌并给出提示', async () => {
    const binding = await readDeviceBinding(scopeOf({
      current: () => ({ baseUrl: 'http://platform.example.com', userToken: 'svc-token', hostToken: 'svc-host' }),
    }))
    expect(binding.baseUrl).toBe('http://platform.example.com')
    expect(binding.userToken).toBe('')
    expect(binding.hostToken).toBe('')
    expect(binding.issue).toContain('明文 http')
  })

  it('服务给出的不合格地址不带出任何令牌', async () => {
    const binding = await readDeviceBinding(scopeOf({
      current: () => ({ baseUrl: 'ftp://platform.example.com', userToken: 'svc-token' }),
    }))
    expect(binding).toMatchObject({ baseUrl: '', userToken: '', hostToken: '' })
    expect(binding.issue).toContain('https')
  })
})

describe('服务缺失时降级读文件', () => {
  it('没有服务时读 link.json', async () => {
    await bindFile({ baseUrl: 'https://file.example.com', username: 'fs', userToken: 'file-token', token: 'file-host' })
    const binding = await readDeviceBinding(scopeOf(undefined))
    expect(binding).toMatchObject({ baseUrl: 'https://file.example.com', username: 'fs', userToken: 'file-token', hostToken: 'file-host' })
  })

  it('该版本的服务没有 current 方法时同样读文件', async () => {
    await bindFile({ baseUrl: 'https://file.example.com', userToken: 'file-token' })
    const binding = await readDeviceBinding(scopeOf({ refresh: async () => undefined }))
    expect(binding).toMatchObject({ baseUrl: 'https://file.example.com', userToken: 'file-token' })
  })

  it('没有宿主作用域时读文件', async () => {
    await bindFile({ baseUrl: 'https://file.example.com', userToken: 'file-token' })
    const binding = await readDeviceBinding(undefined)
    expect(binding).toMatchObject({ baseUrl: 'https://file.example.com', userToken: 'file-token' })
  })
})

describe('登记作用域后，读方无需逐层传 ctx', () => {
  it('登记的作用域让线上知识库的绑定来自服务，撤销后回到文件', async () => {
    const dispose = useLinkServiceScope(scopeOf({
      current: () => ({ baseUrl: 'https://svc.example.com', username: 'ops', userToken: 'svc-token' }),
    }))
    const kb = new OnlineKb(home)
    await kb.init()
    expect(await kb.status()).toMatchObject({ bound: true, baseUrl: 'https://svc.example.com', username: 'ops' })
    dispose()
    expect(await kb.status()).toMatchObject({ bound: false, baseUrl: '' })
  })

  it('新的登记覆盖旧的，旧登记的清理不会撤掉新作用域', async () => {
    const first = useLinkServiceScope(undefined)
    installed = useLinkServiceScope(scopeOf({
      current: () => ({ baseUrl: 'https://svc.example.com', userToken: 'svc-token' }),
    }))
    first()
    expect(await readDeviceBinding()).toMatchObject({ baseUrl: 'https://svc.example.com', userToken: 'svc-token' })
  })
})
