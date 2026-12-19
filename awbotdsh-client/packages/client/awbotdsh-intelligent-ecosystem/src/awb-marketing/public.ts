/**
 * awb-marketing 域公共面：供同插件其他域读取共享公众号配置与客户端能力。
 * 这里只做再导出，实现仍在 settings.ts / wechat.ts。
 */

export { loadSettings as loadMarketingSettings, saveSettings as saveMarketingSettings } from './settings.ts'
export { WECHAT_MP_SECRET_REF, WechatMpClient, WechatMpError } from './wechat.ts'
