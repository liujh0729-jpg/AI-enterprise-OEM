import { join } from 'node:path'

/**
 * The plugin's packaged ComfyUI assets, held by the host instance that was started with that
 * directory. It used to be a module-level `assetRoot` filled by a setter, which made two hosts in
 * one process (tests, a second profile) share one mutable fact and made "assets not configured"
 * a process-wide failure instead of an instance that simply was not given them.
 */
export class ComfyAssets {
  readonly root: string

  constructor(root: string) {
    if (typeof root !== 'string' || !root) throw new Error('ComfyUI 资源目录尚未初始化')
    this.root = root
  }

  /** Resolve one bridge asset shipped with the plugin. */
  path(name: string): string { return join(this.root, name) }
}
