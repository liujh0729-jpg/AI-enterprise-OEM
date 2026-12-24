/**
 * 运行时通过 package exports 加载 `@aipdd/aipdd-ds-harness-remote` 的
 * `dist/index.js`（由 `pnpm build:remote-fork` 从 services/ds-harness-remote 同步）。
 *
 * 这条测试直接 import 真实包入口而不是 mock：若 fork 重新构建后忘记同步 wrapper
 * dist，`setSettingsBindingMount` 会缺失，子插件保存设置时就会把顶层字段写进父条目
 * 并报 `Config field "role" is not volatile`。这里把「dist 与源码导出一致」钉住。
 */
import * as remote from '@aipdd/aipdd-ds-harness-remote'
import { describe, expect, it } from 'vitest'

describe('Remote 构建产物导出', () => {
  it('dist 导出 setSettingsBindingMount，用于把设置写入限定在父条目的 remote 子节', () => {
    expect(typeof remote.setSettingsBindingMount).toBe('function')
  })
})
