/**
 * @file Paths for the OpenCode setup step.
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const OPENCODE_SPEC_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'setup',
  'opencode',
  'config.json',
)
