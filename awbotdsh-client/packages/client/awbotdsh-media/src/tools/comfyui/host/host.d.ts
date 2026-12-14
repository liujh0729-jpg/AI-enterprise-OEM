import type { Context } from '@deepseek-ai/cordis'
import type { ComfyAssets } from '../assets.js'

export const name: string
export const inject: readonly string[]
export function applyHost(ctx: Context, assets: ComfyAssets): Promise<void>
