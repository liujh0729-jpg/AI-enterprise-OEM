/** Sign-out confirmation geometry and destructive styling contract, asserted against the CSS text on disk. */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const css = readFileSync(new URL('../src/client/SignInDialog.module.css', import.meta.url), 'utf8')

it('styles the sign-out confirmation as an outline danger action with existing tokens', () => {
  expect(css).toMatch(/\.dangerButton:not\(:disabled\)\s*\{[^}]*color: var\(--dsw-alias-state-error-primary\);/)
  expect(css).toMatch(/\.dangerButton:not\(:disabled\)\s*\{[^}]*--dsh-button-outline-color: var\(--dsw-alias-state-error-primary\);/)
  expect(css).toMatch(/\.dangerButton:hover:not\(:disabled\)\s*\{[^}]*background: var\(--dsw-alias-interactive-bg-hover-danger\);/)
  expect(css).toMatch(/\.dangerButton\s*\{[^}]*padding: 0 16px;[^}]*font-weight: 500;/)
})