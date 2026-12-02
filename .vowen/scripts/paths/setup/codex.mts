/**
 * @file Paths for the Codex setup step.
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const CODEX_SPEC_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'setup',
  'codex',
  'config.json',
)
