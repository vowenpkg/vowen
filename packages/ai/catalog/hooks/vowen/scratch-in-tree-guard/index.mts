#!/usr/bin/env node
// Claude Code PreToolUse hook — scratch-in-tree-guard.
//
// Blocks a Write/Edit whose content builds a scratch directory INSIDE the
// repository instead of under `os.tmpdir()`.
//
// Why: CLAUDE.md's runtime-state rule says never write runtime or per-checkout
// state into the tracked tree, and it carried no enforcement. vowen-lib grew a
// `tmp/` holding four extracted package trees; markdownlint walks the
// filesystem rather than the git index, so a vendored README in that scratch
// failed the push gate in a repo nobody had touched. Gitignoring `tmp/` and
// teaching three linters to skip it treated the symptom three times over.
//
// There is one home for scratch and it is `os.tmpdir()`. The gitignore entry
// for a stray in-tree scratch dir stays because accidents happen, not as a
// second place anything may be written on purpose.
//
// Detection model. An in-tree scratch path is caught only when the SOURCE SAYS
// SO: a join rooted at a repository token, or a bare relative literal handed to
// a directory-making or writing call.
//
// It deliberately does NOT try to prove a variable's provenance. Most scratch
// in this vowen reaches `mkdtemp` through a helper or a prior binding, and a
// checker that guessed at those would fire on correct code far more often than
// on wrong code. Anchoring on the literal keeps every finding one a reader can
// confirm from the line itself.
//
// Exit codes:
//   0 — pass.
//   2 — block.
//
// Fails open on a malformed payload (exit 0 + stderr log).

import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'
import { namedWithOverflow } from '../_shared/verdict.mts'

export const triggers: readonly string[] = ['tmp']

// The roots that name the repository. A join off any of these lands inside the
// checkout, which is the thing the rule forbids.
const REPO_ROOT_TOKENS: readonly string[] = [
  '__dirname',
  'process.cwd()',
  'REPO_ROOT',
  'projectDir',
  'repoDir',
  'repoRoot',
]

// The calls that CREATE a directory or write a file. A scratch literal only
// matters where something acts on it.
const SCRATCH_SINKS: readonly string[] = [
  'cpSync',
  'mkdir',
  'mkdirSync',
  'mkdtemp',
  'mkdtempSync',
  'writeFile',
  'writeFileSync',
]

function escapeForRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * A repo-anchored join whose next segment is a scratch directory, e.g.
 * `path.join(REPO_ROOT, 'tmp')`. Built per call so no `lastIndex` is shared.
 */
function repoAnchoredScratchRe(): RegExp {
  const roots = REPO_ROOT_TOKENS.map(escapeForRegExp).join('|')
  // oxlint-disable-next-line vowen/require-regex-comment -- documented above
  return new RegExp(
    `\\bjoin\\(\\s*(?:${roots})\\s*,\\s*['"\`]\\.?/?tmp\\b`,
    'g',
  )
}

/**
 * A bare relative scratch literal passed to a directory-making or writing
 * call, e.g. `mkdtempSync('tmp/probe-')`.
 */
function relativeScratchRe(): RegExp {
  const sinks = SCRATCH_SINKS.map(escapeForRegExp).join('|')
  // oxlint-disable-next-line vowen/require-regex-comment -- documented above
  return new RegExp(`\\b(?:${sinks})\\(\\s*['"\`]\\.?/?tmp/`, 'g')
}

/**
 * Every scratch-in-tree construction the content carries, as the matched text.
 * Empty when the content is clean.
 */
export function findScratchInTree(content: string): string[] {
  const found: string[] = []
  const patterns = [repoAnchoredScratchRe(), relativeScratchRe()]
  for (let i = 0, { length } = patterns; i < length; i += 1) {
    const re = patterns[i]!
    let match = re.exec(content)
    while (match) {
      found.push(match[0])
      match = re.exec(content)
    }
  }
  return found
}

export const check = editGuard((_filePath, content) => {
  const found = findScratchInTree(content ?? '')
  if (found.length === 0) {
    return undefined
  }
  return block(
    [
      'scratch-in-tree-guard: builds scratch inside the repository - runtime state never goes in the tracked tree.',
      `saw: ${namedWithOverflow(found, 3)}`,
      'fix: root it at `os.tmpdir()` instead. Allow scratch-in-tree bypass',
    ].join('\n'),
  )
})

export const hook = defineHook({
  bypass: ['scratch-in-tree'],
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'MultiEdit'],
  type: 'guard',
})
void runHook(hook, import.meta.url)
