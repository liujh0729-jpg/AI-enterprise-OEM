import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { applyEntryPatches } from '@deepseek-ai/cordis-plugin-include'
import { loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { describe, expect, it } from 'vitest'
import { DEFAULT_PROFILE_PLUGINS } from '../../../boot/app-boot/src/profile.ts'
import { browserTools } from '../../../client/awbotdsh-api-link/src/browser/browser-tools.ts'
import type { BrowserAutomationService } from '../../../client/awbotdsh-api-link/src/browser/browser-service.ts'
import type { RpaService } from '../../../client/awbotdsh-api-link/src/browser/rpa/service.ts'

const packageName = '@aipdd/dsh-awbotdsh-api-link'
const packageDir = fileURLToPath(new URL('../../../client/awbotdsh-api-link/', import.meta.url))
// JSON.parse 返回 any，是真正的无类型边界：按本测试实际读取的字段就地收窄成局部接口，避免 any 逃逸到断言。
interface BundleManifest { dependencies: Record<string, string> }
interface BrowserManifest {
  version: string
  dsh: {
    bundle: { patch: string }
  }
}
interface NamedTool { name: string }
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as BundleManifest
const browserManifest = JSON.parse(readFileSync(packageDir + 'package.json', 'utf8')) as BrowserManifest

describe('web app browser service composition', () => {
  it('ships the browser service as a runtime dependency and default profile plugin', () => {
    expect(manifest.dependencies[packageName]).toBe('workspace:*')
    expect(DEFAULT_PROFILE_PLUGINS[packageName]).toBe(browserManifest.version)
    expect(browserManifest.dsh.bundle.patch).toBe('./cordis.patch.yml')
    // 原独立浏览器插件已并入 api-link，随包清单与默认 profile 不再单独登记。
    expect(manifest.dependencies['@aipdd/dsh-awbotdsh-browser']).toBeUndefined()
    expect(DEFAULT_PROFILE_PLUGINS['@aipdd/dsh-awbotdsh-browser']).toBeUndefined()
  })

  it('composes the package-owned patch into an enabled entry', () => {
    const patchPath = packageDir + browserManifest.dsh.bundle.patch
    const rows = loadOverlayPatches('awbotdsh-api-link', patchPath)
      .flatMap(patch => patch.insert ?? [])
      .filter(row => row.id === 'awbotdsh-api-link')
    expect(rows).toHaveLength(1)
    const configured = applyEntryPatches(rows, [], (message) => { throw new Error(message) }).data
    expect(configured).toEqual([{
      id: 'awbotdsh-api-link',
      name: packageName,
      config: { path: '/mcp', consent: 'elicit' },
    }])
  })

  it('exposes all browser, Automa, and AIPDD tools from the shipped service factory', () => {
    const tools: NamedTool[] = browserTools({} as BrowserAutomationService)
    expect(tools.map(tool => tool.name)).toEqual([
      'awbotdsh_browser_capabilities',
      'awbotdsh_browser_extensions',
      'awbotdsh_browser_manage',
      'awbotdsh_browser_read',
      'awbotdsh_browser_act',
      'awbotdsh_browser_screenshot',
      'awbotdsh_browser_automa',
      'awbotdsh_browser_aipdd',
    ])
  })

  it('exposes the unified RPA router beside the legacy browser tools', () => {
    const tools: NamedTool[] = browserTools({} as BrowserAutomationService, {} as RpaService)
    expect(tools.map(tool => tool.name)).toEqual([
      'awbotdsh_browser_capabilities',
      'awbotdsh_browser_extensions',
      'awbotdsh_browser_manage',
      'awbotdsh_browser_read',
      'awbotdsh_browser_act',
      'awbotdsh_browser_screenshot',
      'awbotdsh_browser_automa',
      'awbotdsh_browser_aipdd',
      'awbotdsh_rpa_observe',
      'awbotdsh_rpa_act',
      'awbotdsh_rpa_screenshot',
      'awbotdsh_rpa_windows',
    ])
  })
})
