/**
 * Product title of an AWBotDSH browser document.
 *
 * Every AWBotDSH build — signed, unsigned, or a local `--profile local`
 * build — carries the AWBotDSH product name in the document title and in the
 * client's product-title seat. The build profile selects release metadata
 * (commit, version, official branding), never the product name: an unsigned
 * or local build is identified by its version badge, not by replacing
 * "AWBotDSH" with the "local build" marker.
 *
 * `DSH_CLIENT_TITLE` stays the explicit override for a differently branded
 * artifact (the official DSH release sets "DeepSeek Harness").
 * @module client-title
 */

/** Product name every AWBotDSH build titles itself when the build selects no other. */
export const DEFAULT_CLIENT_TITLE = 'AWBotDSH'

/**
 * Resolve the document title of this client build.
 * @param environment - build environment that may carry an explicit title.
 * @returns the explicit `DSH_CLIENT_TITLE`, otherwise the AWBotDSH product name.
 */
export function resolveClientTitle(environment: NodeJS.ProcessEnv): string {
  return environment.DSH_CLIENT_TITLE ?? DEFAULT_CLIENT_TITLE
}

/** Escape build-time text before placing it in the HTML title element. */
export function escapeHtmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * Project the build title into the initial HTML document.
 * @param document - the index.html source as written in the repository.
 * @param title - resolved document title.
 * @returns the document with its single title element replaced.
 */
export function documentTitleHtml(document: string, title: string): string {
  if (!/<title>[^<]*<\/title>/u.test(document)) throw new Error('apps/web: index.html has no title element to project')
  return document.replace(/<title>[^<]*<\/title>/u, () => `<title>${escapeHtmlText(title)}</title>`)
}
