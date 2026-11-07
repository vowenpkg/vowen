import path from 'node:path'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import {
  isAuthoredBuildSegment,
  isGeneratedSourcePath,
  NEVER_GATED_SEGMENTS,
} from '../constants/generated-globs.mts'

// Leading action verbs that mark a filename as an ACTION rather than a
// domain noun. Deliberately excludes predicate prefixes (is/has/can/should)
// and stand-alone single-word names — those are handled by the
// single-segment carve-out, so `normalize.ts` / `validate.ts` stay legal.
// `fix` and `scan` also name domains; a leading token cannot establish a verb.
const ACTION_VERBS: ReadonlySet<string> = new Set([
  'add',
  'apply',
  'build',
  'bump',
  'calculate',
  'check',
  'clean',
  'clear',
  'collect',
  'compile',
  'compute',
  'convert',
  'copy',
  'create',
  'delete',
  'detect',
  'download',
  'ensure',
  'extract',
  'fetch',
  'filter',
  'find',
  'format',
  'gather',
  'generate',
  'get',
  'handle',
  'init',
  'initialize',
  'install',
  'load',
  'make',
  'merge',
  'parse',
  'print',
  'process',
  'read',
  'remove',
  'render',
  'resolve',
  'run',
  'save',
  'send',
  'set',
  'sort',
  'split',
  'strip',
  'sync',
  'trim',
  'update',
  'upload',
  'validate',
  'verify',
  'write',
])

// Basenames, without extension, that are structural, not domain modules.
const EXEMPT_STEMS: ReadonlySet<string> = new Set([
  'constants',
  'index',
  'primordials',
  'types',
])

export type Verdict = {
  ok: boolean
  message?: string | undefined
  suggestion?: string | undefined
}

export function classifyModulePath(absPath: string): Verdict {
  const normalized = normalizePath(absPath)
  const filename = path.posix.basename(normalized)

  // Match TypeScript modules, excluding .d.ts and .d.mts declarations.
  if (!/\.(?:mts|ts)$/.test(filename) || /\.d\.(?:mts|ts)$/.test(filename)) {
    return { ok: true }
  }
  const segments = normalized.split('/')
  if (
    isGeneratedSourcePath(normalized) ||
    segments.some(
      (segment, index) =>
        segment === 'node_modules' ||
        (NEVER_GATED_SEGMENTS.has(segment) &&
          !isAuthoredBuildSegment(segments, index)),
    )
  ) {
    return { ok: true }
  }
  if (!segments.includes('src')) {
    return { ok: true }
  }
  // Tests own their own naming (`<module>.test.mts`); never govern them.
  if (segments.includes('test') || segments.includes('__tests__')) {
    return { ok: true }
  }

  const stem = filename.replace(/\.(?:mts|ts)$/, '')
  if (EXEMPT_STEMS.has(stem) || stem.endsWith('.test')) {
    return { ok: true }
  }

  // Single-word names are domain nouns by construction (`manifest`,
  // `normalize`, `tarball`) — always allowed.
  const parts = stem.split('-')
  if (parts.length < 2) {
    return { ok: true }
  }

  const lead = parts[0]!.toLowerCase()
  if (!ACTION_VERBS.has(lead)) {
    return { ok: true }
  }

  const domain = parts[parts.length - 1]!
  return {
    ok: false,
    message: `${filename} is a verb-phrase (action "${lead}"), not a domain noun`,
    suggestion: `add the function to an existing noun module (e.g. \`${domain}.ts\`), or name the file after its domain noun`,
  }
}
