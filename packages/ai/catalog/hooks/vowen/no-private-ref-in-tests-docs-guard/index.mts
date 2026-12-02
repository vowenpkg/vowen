#!/usr/bin/env node
// Claude Code PreToolUse hook — no-private-ref-in-tests-docs-guard.
//
// HARD-BLOCKS Write/Edit of a unit-test or documentation file whose new
// content references non-public infrastructure:
//
//   - a `example-org/<repo>` slug (or github.com/example-org URL, or
//     git@github.com:example-org remote) whose repo is NOT in the vowen roster —
//     the roster (`vowen-repos.json`) is the SOLE sanctioned private-name
//     list, so any org repo outside it must not be named in tests/docs
//     (fictional slugs like `acme/widgets` instead);
//   - a `linear.app` issue URL;
//   - a Slack thread/archive link.
//
// Tests and docs ship in public repos and survive squashes — a private repo
// name, ticket, or thread link in them is a durable leak. The sibling
// `private-name-nudge` primes the same rule on Bash publish surfaces; this
// guard enforces the deterministic subset at file-write time. Company and
// customer NAMES stay nudge-territory: a denylist of them would itself be
// the leak.
//
// Bypass: `Allow private-ref-in-tests-docs bypass` in a recent user turn
// (e.g. a doc legitimately citing a public non-vowen example-org repo).

import { normalizePath } from '../_shared/normalize-path.mts'

import { VOWEN_REPO_NAMES } from '../_shared/vowen/repos.mts'
import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'

// example-org org references in any of the shapes that name a repo:
//   example-org/<repo>   github.com/example-org/<repo>   git@github.com:example-org/<repo>
// Shape described above.
// oxlint-disable-next-line vowen/require-regex-comment -- shape described
const ORG_REPO_RE = /\bexample-org[/:]([\w.-]+)/g

// Shape described above.
// oxlint-disable-next-line vowen/require-regex-comment -- shape described
const LINEAR_RE = /\blinear\.app\//i
// Shape described above.
// oxlint-disable-next-line vowen/require-regex-comment -- shape described
const SLACK_RE = /\b(?:app\.)?slack\.com\/(?:archives|client)\//i

const VOWEN_NAMES_LOWER: ReadonlySet<string> = new Set(
  VOWEN_REPO_NAMES.map(n => n.toLowerCase()),
)

// True when `filePath` is a unit-test or documentation surface. Plans +
// reports under .claude/ are non-committable scratch, not shipped docs.
export function isTestOrDocPath(filePath: string): boolean {
  const p = normalizePath(filePath)
  if (p.includes('/.claude/plans/') || p.includes('/.claude/reports/')) {
    return false
  }
  if (/\.test\.[cm]?[jt]sx?$/.test(p) || p.includes('/test/')) {
    return true
  }
  return p.endsWith('.md') || p.includes('/docs/')
}

// The private references found in `content`: non-roster example-org repo slugs,
// Linear URLs, Slack thread links. Empty when the content is clean.
export function privateRefsIn(content: string): string[] {
  const found: string[] = []
  for (const m of content.matchAll(ORG_REPO_RE)) {
    const repo = m[1]!.replace(/\.git$/, '')
    if (!VOWEN_NAMES_LOWER.has(repo.toLowerCase())) {
      found.push(`example-org/${repo} (not in the vowen roster)`)
    }
  }
  if (LINEAR_RE.test(content)) {
    found.push('a linear.app issue URL')
  }
  if (SLACK_RE.test(content)) {
    found.push('a Slack thread link')
  }
  return [...new Set(found)]
}

export const hook = defineHook({
  bypass: ['private-ref-in-tests-docs'],
  check: editGuard((filePath, content) => {
    if (!isTestOrDocPath(filePath)) {
      return undefined
    }
    if (!content) {
      return undefined
    }
    const refs = privateRefsIn(content)
    if (!refs.length) {
      return undefined
    }
    return block(
      [
        'no-private-ref-in-tests-docs-guard: this test/doc file references non-public infrastructure - tests and docs ship publicly and survive squashes.',
        `saw: ${refs.join('; ')} in ${filePath}`,
        'fix: use a fictional slug (e.g. acme/widgets) instead of a real private repo, Linear issue, or Slack thread.',
      ].join('\n'),
    )
  }),
  event: 'PreToolUse',
  matcher: ['Edit', 'MultiEdit', 'Write'],
  type: 'guard',
})
void runHook(hook, import.meta.url)
