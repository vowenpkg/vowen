import path from 'node:path'

import { REPO_ROOT } from './runtime.mts'

export const AI_SOURCE_RELATIVE_DIR = 'scripts/vowen/ai'
export const AI_SOURCE_DIR = path.join(REPO_ROOT, AI_SOURCE_RELATIVE_DIR)
