import { accountAipddTools } from './account.js'
import { arkTools } from './ark.js'
import { catalogTools } from './catalog.js'
import { computeTools } from './compute.js'
import { enhancementTools } from './enhance.js'
import { maasTools } from './maas.js'
import { mediaAipddTools } from './media.js'
import { textAipddTools } from './text.js'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

/** Build the complete AIPDD capability tool surface for one Host context. */
export function aipddTools(ctx: Context): ToolDefinition[] {
  return [
    ...textAipddTools(ctx),
    ...mediaAipddTools(ctx),
    ...accountAipddTools(ctx),
    ...enhancementTools(ctx),
    ...catalogTools(ctx),
    ...maasTools(ctx),
    ...arkTools(ctx),
    ...computeTools(ctx),
  ]
}
