/**
 * @file Paths for the Claude setup step.
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const CLAUDE_SPEC_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'setup',
  'claude',
  'config.json',
)
