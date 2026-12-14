/**
 * Credential reference names shared by every domain.
 *
 * The credential store is keyed by these strings; renaming one silently
 * orphans a user's saved key, so they live in one module.
 */

export const AIPDD_KEY_REF = 'AIPDD_API_KEY'
export const PLATFORM_KEY_REF = 'AWBOTDSH_PLATFORM_KEY'
export const API_PLAZA_KEY_REF = 'AWBOTDSH_API_PLAZA_KEY'

/** Per-platform-model-channel credential reference. */
export function platformChannelKeyRef(channelKey: string): string {
  return `AWBOTDSH_PLATFORM_${channelKey.replace(/[^A-Za-z0-9]/g, '_').toUpperCase()}_KEY`
}

/** Per-OSS-provider secret reference. */
export function ossSecretRef(provider: string): string {
  return `AWBOTDSH_OSS_${provider.replace(/[^A-Za-z0-9]/g, '_').toUpperCase()}_SECRET_KEY`
}
