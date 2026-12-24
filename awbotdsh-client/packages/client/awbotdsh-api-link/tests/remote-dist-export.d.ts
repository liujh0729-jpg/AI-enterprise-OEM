/**
 * The remote fork publishes a bundled `dist/index.js` without declarations; the
 * export test only reads that runtime bundle, so declare the checked member locally.
 */
declare module '@aipdd/aipdd-ds-harness-remote' {
  export function setSettingsBindingMount(resolve: (entryId: string, ctx: unknown) => unknown): () => void
}
