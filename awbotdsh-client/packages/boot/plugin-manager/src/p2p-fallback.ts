/** Decides when a failed tarball installation may retry through the P2P plugin channel. */
import type { PluginInstallFailureKind } from './types.ts'

/** Only the product's own plugins participate in the P2P plugin channel. */
export const MIRRORED_PACKAGE_PREFIX = '@aipdd/'

/** Whether a package belongs to the mirrored product plugin scope. */
export function isMirroredPlugin(name: string): boolean {
  return name.startsWith(MIRRORED_PACKAGE_PREFIX)
}

/** Whether a spec is an HTTP(S) tarball, the only form the P2P plugin channel mirrors. */
export function isHttpTarballSpec(spec: string): boolean {
  return /^https?:\/\//iu.test(spec) && /\.tgz(?:$|[?#])/iu.test(spec)
}

/** Inputs of one failed pnpm run that decide whether the P2P fallback is worth trying. */
export interface P2PFallbackInput {
  readonly name: string
  readonly spec: string
  readonly expectedSha256?: string | undefined
  readonly kind?: PluginInstallFailureKind | undefined
  readonly timedOut?: boolean | undefined
}

/**
 * A P2P retry only helps for the product's `@aipdd/` plugins when the index supplied a
 * content digest and the failure is the source host: unreachable, timed out, or the release
 * asset disappeared. Compatibility, build-script, permission and integrity failures describe
 * the package itself, so the same bytes would fail again.
 * @param input - the failed run's package name, spec, digest, and classified failure.
 * @returns whether the manager should fetch the tarball from the P2P channel and retry.
 */
export function shouldUseP2PFallback(input: P2PFallbackInput): boolean {
  if (!isMirroredPlugin(input.name)) return false
  if (input.expectedSha256 === undefined || !isHttpTarballSpec(input.spec)) return false
  return input.timedOut === true
    || input.kind === 'network'
    || input.kind === 'timeout'
    || input.kind === 'not-found'
}
