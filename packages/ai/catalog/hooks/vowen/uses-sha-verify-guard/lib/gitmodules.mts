// Edit/Write surface for `.gitmodules`.
// Validates each `[submodule "..."]` block:
//   - the preceding `# <name>-v<version> sha256:<64hex>` header comment
//   - the `ref = <40hex>` field shape
//   - when cache is provided, reachability of refSha in the
//     submodule's GitHub url

import { verifyCommitSha } from './cache.mts'
import type { Cache } from './cache.mts'
import type { SubmoduleIssue } from './issue-types.mts'
import {
  GITMODULES_HEADER_RE,
  GITMODULES_REF_RE,
  GITMODULES_URL_RE,
  SUBMODULE_OPEN_RE,
} from './regexes.mts'

interface Block {
  name: string
  startLine: number
  headerCommentSha: string | undefined
  refSha: string | undefined
  ownerRepo: string | undefined
}

// Scans backwards from the `[submodule "..."]` line for the pin header
// comment. A blank line or another block header ends the run of comment lines
// that belong to this block.
function headerShaAbove(
  lines: readonly string[],
  openIndex: number,
): string | undefined {
  for (let j = openIndex - 1; j >= 0; j -= 1) {
    const prev = lines[j]!
    if (prev.trim() === '' || SUBMODULE_OPEN_RE.test(prev)) {
      return undefined
    }
    const headerMatch = GITMODULES_HEADER_RE.exec(prev)
    if (headerMatch) {
      return headerMatch.groups!['sha']
    }
  }
  return undefined
}

// Scans forwards through the block body for the two fields the pin needs. Any
// `[` at the start of a line opens the next section and ends this block.
function refAndOwnerRepoBelow(
  lines: readonly string[],
  openIndex: number,
): { refSha: string | undefined; ownerRepo: string | undefined } {
  let refSha: string | undefined
  let ownerRepo: string | undefined
  for (let j = openIndex + 1; j < lines.length; j += 1) {
    const next = lines[j]!
    if (/^\s*\[/.test(next)) {
      break
    }
    if (!refSha) {
      refSha = GITMODULES_REF_RE.exec(next)?.groups!['ref']
    }
    if (!ownerRepo) {
      ownerRepo = GITMODULES_URL_RE.exec(next)?.groups!['ownerRepo']
    }
  }
  return { refSha, ownerRepo }
}

function collectSubmoduleBlocks(lines: readonly string[]): Block[] {
  const blocks: Block[] = []
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const open = SUBMODULE_OPEN_RE.exec(lines[i]!)
    if (!open) {
      continue
    }
    const { ownerRepo, refSha } = refAndOwnerRepoBelow(lines, i)
    blocks.push({
      name: open.groups!['name']!,
      startLine: i + 1,
      headerCommentSha: headerShaAbove(lines, i),
      refSha,
      ownerRepo,
    })
  }
  return blocks
}

// The content-hash pin: a `# <name>-v<version> sha256:<64hex>` comment above the
// block.
function headerCommentIssues(block: Block): SubmoduleIssue[] {
  if (!block.headerCommentSha) {
    return [
      {
        submodule: block.name,
        line: block.startLine,
        problem:
          'missing `# <name>-v<version> sha256:<64hex>` comment above the [submodule] block (content-hash pin required)',
      },
    ]
  }
  if (!/^[0-9a-f]{64}$/.test(block.headerCommentSha)) {
    return [
      {
        submodule: block.name,
        line: block.startLine,
        problem: `header comment sha256 must be exactly 64 hex chars; got ${block.headerCommentSha.length}`,
      },
    ]
  }
  return []
}

// The commit-SHA pin: a well-shaped `ref = <40hex>`, and when a cache is on
// hand, a SHA that GitHub still resolves.
function refPinIssues(
  block: Block,
  cache: Cache | undefined,
): SubmoduleIssue[] {
  if (!block.refSha) {
    return [
      {
        submodule: block.name,
        line: block.startLine,
        problem:
          'missing `ref = <40hex>` field inside the [submodule] block (commit-SHA pin required)',
      },
    ]
  }
  if (!/^[0-9a-f]{40}$/.test(block.refSha)) {
    return [
      {
        submodule: block.name,
        line: block.startLine,
        problem: `ref must be exactly 40 hex chars; got ${block.refSha.length}`,
      },
    ]
  }
  // Reachability check — refSha is a full 40-char hex, ownerRepo came from a
  // GitHub `url = ` line. If gh api says the commit doesn't exist in that repo,
  // the pin is broken (typo, fabricated SHA, force-pushed branch that removed
  // the commit).
  if (
    cache &&
    block.ownerRepo &&
    !verifyCommitSha(block.ownerRepo, block.refSha, cache)
  ) {
    return [
      {
        submodule: block.name,
        line: block.startLine,
        problem: `ref SHA ${block.refSha.slice(0, 10)}… not reachable in ${block.ownerRepo} (gh api 404). Either the SHA was mistyped, the commit was force-pushed away, or the repo is private and gh isn't authed for it.`,
      },
    ]
  }
  return []
}

export function findGitmodulesIssues(
  content: string,
  cache?: Cache | undefined,
): SubmoduleIssue[] {
  const issues: SubmoduleIssue[] = []
  for (const block of collectSubmoduleBlocks(content.split(/\r?\n/))) {
    issues.push(...headerCommentIssues(block), ...refPinIssues(block, cache))
  }
  return issues
}
