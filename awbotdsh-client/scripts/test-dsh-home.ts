/**
 * Point `DSH_HOME` at a throwaway directory for every Vitest process.
 *
 * Plugin services persist into `$DSH_HOME` (pairing profiles, settings, ledgers). A suite that
 * sets `DSH_HOME` for its own fixture and forgets to restore it leaves later suites writing
 * into the developer's real `~/.dsh`; the last writer wins and real user data is replaced by
 * fixture values. Giving every run a private home makes that class of accident impossible,
 * whether or not an individual suite restores its own override.
 *
 * A run that genuinely needs the real home (none should) can pass `AWBOTDSH_TEST_REAL_HOME=1`.
 * @module
 */

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** This module's path as a `setupFiles` entry, so its own wiring test names it once. */
export const TEST_DSH_HOME_SETUP_FILE = './scripts/test-dsh-home.ts'

if (!process.env.DSH_HOME || !process.env.AWBOTDSH_TEST_REAL_HOME) {
  process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dsh-test-home-'))
}
