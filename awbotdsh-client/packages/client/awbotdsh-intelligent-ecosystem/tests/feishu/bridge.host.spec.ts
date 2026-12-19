import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FeishuService } from '../../src/feishu/service.ts'
import { createFeishuBridge } from '../../src/feishu/bridge.ts'
import { MemoryCredentialStore } from './fake.ts'

describe('Feishu auto-upgrade hook', () => {
  it('fires on status only while autoUpgrade is enabled', async () => {
    const root = mkdtempSync(join(tmpdir(), 'feishu-auto-upgrade-'))
    try {
      let calls = 0
      const service = new FeishuService({
        credentials: new MemoryCredentialStore(),
        dataDir: root,
        packageRoot: join(root, 'pkg'),
        explicitCliPath: join(root, 'missing-lark-cli.exe'),
        platform: 'win32',
        env: { PATH: '' },
        autoUpgradeHook: () => { calls += 1 },
      })
      await service.status()
      expect(calls).toBe(1)
      await service.saveSettings({ autoUpgrade: false })
      await service.status()
      expect(calls).toBe(1)
      await service.saveSettings({ autoUpgrade: true })
      await service.status()
      expect(calls).toBe(2)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('Feishu product bridge adapter', () => {
  it('maps service operations, URLs and errors into bridge results', async () => {
    const publishMarkdownDoc = vi.fn(async () => ({
      ok: true,
      dryRun: false,
      confirmationRequired: false,
      code: '',
      data: { document_id: 'doc-1', url: 'https://feishu.test/doc/1' },
      error: '',
      hint: '',
      missingScopes: [],
    }))
    const sendTextMessage = vi.fn(async () => ({
      ok: true,
      dryRun: false,
      confirmationRequired: false,
      code: '',
      data: { message_id: 'om_1' },
      error: '',
      hint: '',
      missingScopes: [],
    }))
    const uploadFile = vi.fn(async () => ({
      ok: false,
      dryRun: false,
      confirmationRequired: false,
      code: 'FEISHU_DENIED',
      data: null,
      error: 'no permission',
      hint: 'check scopes',
      missingScopes: ['drive:file:upload'],
    }))
    const status = vi.fn(async () => ({ configured: true }))
    const bridge = createFeishuBridge({ status, publishMarkdownDoc, sendTextMessage, uploadFile } as never)

    expect(await bridge.isConfigured()).toBe(true)
    const doc = await bridge.publishMarkdown({ title: '标题', markdown: '# 正文', folderToken: 'fld_1' })
    expect(doc).toEqual({ ok: true, token: 'doc-1', url: 'https://feishu.test/doc/1' })
    expect(publishMarkdownDoc).toHaveBeenCalledWith({
      title: '标题',
      markdown: '# 正文',
      folderToken: 'fld_1',
      confirm: true,
    })

    const msg = await bridge.sendText({ text: '[event] hello', chatId: 'oc_123', identity: 'bot', confirm: true })
    expect(msg).toEqual({ ok: true })
    expect(sendTextMessage).toHaveBeenCalledWith({ text: '[event] hello', chatId: 'oc_123', as: 'bot', confirm: true })

    const failed = await bridge.uploadFile({ name: 'a.txt', base64: 'QQ==' })
    expect(failed).toEqual({ ok: false, error: 'no permission' })
    expect((await bridge.sendText({ text: 'x' })).ok).toBe(false)
  })
})
