import type { Context } from '@deepseek-ai/cordis'
import { ComfyAssets } from './assets.js'
import { applyHost, inject, name } from './host/host.js'

export { inject, name }

/** Mount the vendored ComfyUI host with plugin-relative bridge assets held by this instance. */
export async function applyComfyUI(ctx: Context, assetRoot: string): Promise<void> {
  await applyHost(ctx, new ComfyAssets(assetRoot))
}
