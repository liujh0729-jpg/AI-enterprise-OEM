/**
 * Credential reference names shared by every domain.
 *
 * The credential store is keyed by these strings; renaming one silently
 * orphans a user's saved key, so they live in one module.
 */

import { createHash } from 'node:crypto'

export const AIPDD_KEY_REF = 'AIPDD_API_KEY'
export const PLATFORM_KEY_REF = 'AWBOTDSH_PLATFORM_KEY'
export const API_PLAZA_KEY_REF = 'AWBOTDSH_API_PLAZA_KEY'

/**
 * Per-platform-model-channel credential reference.
 *
 * The readable part collapses non-alphanumerics, so `a-b` and `a_b` would share a
 * reference and one channel's cleanup could delete the other's live key. A short
 * digest of the exact key keeps the name readable while making collisions impossible;
 * it must stay stable for a given key or saved credentials would be orphaned.
 */
export function platformChannelKeyRef(channelKey: string): string {
  const readable = channelKey.replace(/[^A-Za-z0-9]/g, '_').toUpperCase()
  const digest = createHash('sha256').update(channelKey).digest('hex').slice(0, 8).toUpperCase()
  return `AWBOTDSH_PLATFORM_${readable}_${digest}_KEY`
}

/** Per-OSS-provider secret reference. */
export function ossSecretRef(provider: string): string {
  return `AWBOTDSH_OSS_${provider.replace(/[^A-Za-z0-9]/g, '_').toUpperCase()}_SECRET_KEY`
}
