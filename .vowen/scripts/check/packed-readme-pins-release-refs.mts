#!/usr/bin/env node
/*
 * @file Publish gate: no README this repo packs may ship a raw-GitHub ref to
 *   its OWN repo at `HEAD`.
 *
 *   `HEAD` follows the default branch. A ref pinned to it renders whatever is
 *   committed TODAY, so a frozen release page shows a moving image: the
 *   coverage badge on a published package reports a number from a commit that
 *   release never contained. An absolute URL is not immutable.
 *
 *   `registry/pin-readme.mts` exists to close this at pack time, and the
 *   missed ref is why this gate exists. That pass matched RELATIVE `assets/…`
 *   refs only; the badge generators had since moved to absolute-at-`HEAD`,
 *   which slid every ref out of the matcher while leaving them just as
 *   mutable. The pin reported "nothing to pin" and the release shipped. A
 *   silent no-op is the failure mode a pin cannot self-report, so the
 *   invariant is asserted here instead of trusted.
 *
 *   WHAT IT MEASURES. The pin applied to the on-disk README, then the RESULT
 *   scanned for any surviving own-repo `HEAD` url. It models the packed bytes
 *   rather than packing: packing needs a build, and the property under test is
 *   whether the pin reaches every ref, which the rewrite's own output answers
 *   exactly.
 *
 *   The scan is deliberately WIDER than the pin. Reusing the pin's own
 *   definition of "a ref" would make this a tautology — it could only ever
 *   confirm that the matcher matches what the matcher looks at, and the 7.0.0
 *   miss was precisely a ref moving OUT of that surface. So the gate searches
 *   the whole rendered document for the `HEAD` base, and catches a shape the
 *   pin has no case for at all: an `<object data>`, a new attribute, a bare
 *   autolink. Code is masked first, because a `HEAD` url inside a fenced block
 *   or an inline span is a README documenting its own badge markup, and an
 *   HTML comment is not rendered at all.
 *
 *   Scoped to this repo's own `owner/repo`. A third party's raw URL is content
 *   we neither own nor tag, and is not ours to repin.
 *
 *   Fails-open (exit 0) when there is nothing to judge: no resolvable GitHub
 *   slug, or no README. Fails loud when a ref survives the pin, naming each
 *   one — the fix is always to teach the pin that shape, never to hand-edit
 *   the README, whose committed `HEAD` refs are correct for GitHub readers.
 *
 *   Exit codes: 0 — every packed ref is immutable, or nothing to check;
 *   1 — a ref would ship at `HEAD`.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from './debug.mts'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { RAW_HEAD_REF, rawBaseUrl, repoGitHubSlug } from '../github/raw-url.mts'
import { REPO_ROOT } from '../paths.mts'
import { parseMarkdown, walkMarkdown } from '../lib/markdown-ast.mts'
import { pinReadmeAssets } from '../registry/pin-readme.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// A stand-in for the release ref the real pin resolves. Any value that is not
// `HEAD` proves the same thing: a ref the pin reaches becomes immutable, a ref
// it misses stays at `HEAD`. Shaped like a commit sha so a failure message
// reads the way a real pinned url does.
const PROBE_REF = '0'.repeat(40)

export interface PackedReadmeCheckConfig {
  // Suppress the pass message.
  quiet?: boolean | undefined
  // Repo root holding the README and the package.json naming the slug.
  repoRoot: string
}

// Where a url stops in markdown or raw HTML.
const TERMINATORS = new Set([
  '\t',
  '\n',
  '\r',
  ' ',
  "'",
  '"',
  ')',
  ']',
  '`',
  '<',
  '>',
])

// An HTML comment is not rendered, so a url inside one ships nothing.
// oxlint-disable-next-line vowen/require-regex-comment -- described above
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g

/**
 * `markdown` with every span a reader never resolves replaced by spaces of the
 * same width: fenced and indented code, inline code spans, and HTML comments.
 * Same length in, same length out, so offsets still line up with the source.
 * Pure.
 */
export function maskUnrenderedSpans(markdown: string): string {
  const chars = [...markdown]
  const blank = (start: number, end: number): void => {
    for (let i = start; i < end && i < chars.length; i += 1) {
      // Keep newlines so the mask cannot merge two lines into one token.
      if (chars[i] !== '\n') {
        chars[i] = ' '
      }
    }
  }
  for (const node of walkMarkdown(parseMarkdown(markdown))) {
    if (node.type !== 'code' && node.type !== 'inlineCode') {
      continue
    }
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (start !== undefined && end !== undefined) {
      blank(start, end)
    }
  }
  let masked = chars.join('')
  for (const match of masked.matchAll(HTML_COMMENT_RE)) {
    const start = match.index
    blank(start, start + match[0].length)
  }
  masked = chars.join('')
  return masked
}

/**
 * Every own-repo `HEAD` url still readable in `readme` AFTER the publish-time
 * pin runs over it. Empty means nothing this repo packs tracks the default
 * branch.
 *
 * Wider than the pin on purpose: the whole rendered document is searched, not
 * just the refs the pin knows how to rewrite, so a ref shape the pin has no
 * case for is a finding rather than a blind spot. Each hit is returned as the
 * url up to the first whitespace, quote or markdown delimiter, which is enough
 * to name it in a failure. Pure.
 */
export function findRawHeadRefs(readme: string, slug: string): string[] {
  const headBase = rawBaseUrl(slug, RAW_HEAD_REF)
  const masked = maskUnrenderedSpans(readme)
  const found: string[] = []
  for (let at = masked.indexOf(headBase); at !== -1;) {
    let end = at
    while (end < masked.length && !TERMINATORS.has(masked[end]!)) {
      end += 1
    }
    found.push(masked.slice(at, end))
    at = masked.indexOf(headBase, end)
  }
  return found
}

export function unpinnedHeadRefs(readme: string, slug: string): string[] {
  return findRawHeadRefs(pinReadmeAssets(readme, slug, PROBE_REF), slug)
}

/**
 * Run the gate against `cfg.repoRoot`. Returns the process exit code.
 */
export function checkPackedReadmePinsReleaseRefs(
  cfg: PackedReadmeCheckConfig,
): number {
  const slug = repoGitHubSlug(cfg.repoRoot)
  const readmePath = path.join(cfg.repoRoot, 'README.md')
  if (!slug || !existsSync(readmePath)) {
    // Nothing to judge: an unpinnable repo has no own-repo ref to move.
    return 0
  }
  const stale = unpinnedHeadRefs(readFileSync(readmePath, 'utf8'), slug)
  if (stale.length) {
    logger.fail(
      `[check-packed-readme-pins-release-refs] ${stale.length} README ref(s) would ship pinned to the moving \`HEAD\`.`,
    )
    logger.error(`  Where: ${readmePath}`)
    for (const ref of stale) {
      logger.error(`    ${ref}`)
    }
    logger.error(
      `  Saw: a raw-GitHub ref to ${slug} at \`${RAW_HEAD_REF}\`, which the publish-time pin left alone; wanted every own-repo ref rewritten to the release commit sha.`,
    )
    logger.error(
      '  Fix: teach `.vowen/scripts/registry/pin-readme.mts` this ref shape, then re-run. Do NOT hand-edit the README: the committed `HEAD` ref is correct for readers on GitHub, and only the PACKED copy is pinned.',
    )
    return 1
  }
  if (!cfg.quiet) {
    debugNs(
      'vowen:check',
      '[check-packed-readme-pins-release-refs] every packed README ref pins to the release ref.',
    )
  }
  return 0
}

export function main(): void {
  process.exitCode = checkPackedReadmePinsReleaseRefs({
    quiet: process.argv.includes('--quiet'),
    repoRoot: REPO_ROOT,
  })
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks no packed README ships a raw-GitHub ref to its own repo at HEAD',
  help: `Usage: node .vowen/scripts/check/packed-readme-pins-release-refs.mts [flags]

  --quiet  suppress the pass message`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
