/** Staging evidence of the bundled Douyin official CLI. */
export interface DouyinCliStaging {
  readonly staged: boolean
  readonly path: string
  readonly sha256: string
  readonly version: string
}

/**
 * Copy the bundled CLI for one target and write a SHA-256 record next to it.
 * A missing binary warns and skips instead of failing packaging.
 * @param target - Desktop target platform and architecture.
 * @param destination - Build-owned staging directory.
 * @returns Staging evidence.
 */
export function prepareDouyinCli(
  target: { platform?: string, arch?: string },
  destination: string,
): DouyinCliStaging
