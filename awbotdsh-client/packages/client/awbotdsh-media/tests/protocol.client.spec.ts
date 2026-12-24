import { describe, expect, it } from 'vitest'
import { comfyOpenStatusMessage, comfyReadinessMessage, localeMessage, PANEL_MESSAGES, parsePanelMessage, pickDirectoryResultMessage, themeMessage } from '../src/client/protocol.ts'

describe('面板 postMessage 协议', () => {
  it('消息名与 panel/*.js 的发送方一致', () => {
    expect(PANEL_MESSAGES).toEqual({
      ready: 'awbotdsh-media:ready',
      openTools: 'awbotdsh-media:open-tools',
      openComfyUI: 'awbotdsh-media:open-comfyui',
      openComfyMarket: 'awbotdsh-media:open-comfy-market',
      comfyProbe: 'awbotdsh-media:comfyui-probe',
      openComputeSettings: 'awbotdsh-media:open-compute-settings',
      openImageEditor: 'awbotdsh-media:open-image-editor',
      openStage: 'awbotdsh-media:open-stage',
      openGarment: 'awbotdsh-media:open-garment',
      pickDirectory: 'awbotdsh-media:pick-directory',
      pickDirectoryResult: 'awbotdsh-media:picked-directory',
      locale: 'awbotdsh-media:locale',
      theme: 'awbotdsh:theme',
      comfyOpenStatus: 'awbotdsh-media:comfyui-status',
      comfyReadiness: 'awbotdsh-media:comfyui-readiness',
    })
  })

  it('pick-directory 是无参数请求，picked-directory 回传路径', () => {
    expect(parsePanelMessage({ type: 'awbotdsh-media:pick-directory' })).toEqual({ type: 'awbotdsh-media:pick-directory' })
    expect(pickDirectoryResultMessage('C:/media/drafts')).toEqual({ type: 'awbotdsh-media:picked-directory', path: 'C:/media/drafts' })
    expect(pickDirectoryResultMessage('')).toEqual({ type: 'awbotdsh-media:picked-directory', path: '' })
  })

  it('识别 ready 与无参数打开消息', () => {
    expect(parsePanelMessage({ type: 'awbotdsh-media:ready' })).toEqual({ type: 'awbotdsh-media:ready' })
    expect(parsePanelMessage({ type: 'awbotdsh-media:open-comfyui' })).toEqual({ type: 'awbotdsh-media:open-comfyui' })
    expect(parsePanelMessage({ type: 'awbotdsh-media:open-comfy-market' })).toEqual({ type: 'awbotdsh-media:open-comfy-market' })
    expect(parsePanelMessage({ type: 'awbotdsh-media:comfyui-probe' })).toEqual({ type: 'awbotdsh-media:comfyui-probe' })
    expect(parsePanelMessage({ type: 'awbotdsh-media:open-compute-settings' })).toEqual({ type: 'awbotdsh-media:open-compute-settings' })
    expect(parsePanelMessage({ type: 'awbotdsh-media:open-image-editor' })).toEqual({ type: 'awbotdsh-media:open-image-editor' })
  })

  it('open-tools 默认 video，只有显式 image 才切到图片工具', () => {
    expect(parsePanelMessage({ type: 'awbotdsh-media:open-tools', projectId: 'p1' })).toEqual({
      type: 'awbotdsh-media:open-tools',
      projectId: 'p1',
      category: 'video',
    })
    expect(parsePanelMessage({ type: 'awbotdsh-media:open-tools', projectId: 'p1', category: 'image' })).toEqual({
      type: 'awbotdsh-media:open-tools',
      projectId: 'p1',
      category: 'image',
    })
    expect(parsePanelMessage({ type: 'awbotdsh-media:open-tools', projectId: 'p1', category: 'audio' })).toEqual({
      type: 'awbotdsh-media:open-tools',
      projectId: 'p1',
      category: 'video',
    })
  })

  it('open-tools 缺少字符串 projectId 时忽略', () => {
    expect(parsePanelMessage({ type: 'awbotdsh-media:open-tools' })).toBeNull()
    expect(parsePanelMessage({ type: 'awbotdsh-media:open-tools', projectId: 42 })).toBeNull()
    expect(parsePanelMessage({ type: 'awbotdsh-media:open-tools', projectId: '' })).toEqual({
      type: 'awbotdsh-media:open-tools',
      projectId: '',
      category: 'video',
    })
  })


  it('open-stage 与 open-garment 透传字符串 projectId，缺失或非字符串时为空白串', () => {
    expect(parsePanelMessage({ type: 'awbotdsh-media:open-stage', projectId: 'p1' })).toEqual({
      type: 'awbotdsh-media:open-stage',
      projectId: 'p1',
    })
    expect(parsePanelMessage({ type: 'awbotdsh-media:open-stage' })).toEqual({
      type: 'awbotdsh-media:open-stage',
      projectId: '',
    })
    expect(parsePanelMessage({ type: 'awbotdsh-media:open-garment', projectId: 'p1' })).toEqual({
      type: 'awbotdsh-media:open-garment',
      projectId: 'p1',
    })
    expect(parsePanelMessage({ type: 'awbotdsh-media:open-garment' })).toEqual({
      type: 'awbotdsh-media:open-garment',
      projectId: '',
    })
    expect(parsePanelMessage({ type: 'awbotdsh-media:open-garment', projectId: 42 })).toEqual({
      type: 'awbotdsh-media:open-garment',
      projectId: '',
    })
    expect(parsePanelMessage({ type: 'awbotdsh-media:open-garment', projectId: '' })).toEqual({
      type: 'awbotdsh-media:open-garment',
      projectId: '',
    })
  })

  it('忽略非对象、缺少 type 与未知消息', () => {
    expect(parsePanelMessage(null)).toBeNull()
    expect(parsePanelMessage('awbotdsh-media:ready')).toBeNull()
    expect(parsePanelMessage({})).toBeNull()
    expect(parsePanelMessage({ type: 'awbotdsh-media:unknown' })).toBeNull()
    expect(parsePanelMessage({ type: 'awbotdsh:theme', appearance: 'dark' })).toBeNull()
  })

  it('宿主消息带固定字段', () => {
    expect(localeMessage('en')).toEqual({ type: 'awbotdsh-media:locale', locale: 'en' })
    expect(themeMessage('dark')).toEqual({ type: 'awbotdsh:theme', appearance: 'dark', source: 'client' })
    expect(comfyOpenStatusMessage('starting')).toEqual({ type: 'awbotdsh-media:comfyui-status', status: 'starting' })
    expect(comfyReadinessMessage(true)).toEqual({ type: 'awbotdsh-media:comfyui-readiness', ready: true })
    expect(comfyReadinessMessage(false)).toEqual({ type: 'awbotdsh-media:comfyui-readiness', ready: false })
    expect(comfyOpenStatusMessage('error', 'need-setup', '未配置')).toEqual({
      type: 'awbotdsh-media:comfyui-status', status: 'error', code: 'need-setup', message: '未配置',
    })
  })
})
