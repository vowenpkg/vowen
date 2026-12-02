/**
 * Publish-time README assets use the selected release tag for npm and cargo.
 * The publish pipeline binds that tag to the recorded staged content commit.
 * Source README bytes are restored after packing, including failed packs.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'

import { runCapture } from './shared.mts'
import {
  parseGitHubSlug,
  RAW_HEAD_REF,
  rawBaseUrl,
} from '../github/raw-url.mts'
import {
  htmlAttributeValues,
  parseMarkdown,
  replaceRanges,
  urlOffset,
  walkMarkdown,
} from '../lib/markdown-ast.mts'
import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'

import type { SourceEdit } from '../lib/markdown-ast.mts'

// The relative-ref sentinel. Only refs with this exact leading path are
// pinned; an absolute ref never starts with it, which is also what makes the
// rewrite idempotent.
const RELATIVE_PREFIX = 'assets/'

// The raw-HTML attributes that carry an asset ref: `src` on `<img>`, `srcset`
// on the `<picture><source>` dark/light variants.
const PINNED_ATTRS = new Set(['src', 'srcset'])

/**
 * Rewrite the README's asset refs to this repo's raw-GitHub base at `ref`.
 * Two shapes are pinned, both to the same destination:
 *
 * - RELATIVE `assets/…` — prefixed with the base, as hand-written READMEs carry
 *   them.
 * - ABSOLUTE at `HEAD` — `…/<owner>/<repo>/HEAD/assets/…`, as the badge
 *   generators emit them. `HEAD` follows the default branch, so shipping one
 *   unpinned lets a later commit change what a frozen release page renders.
 *
 * SCOPED TO THIS REPO. The absolute match is anchored on the full
 * `raw.githubusercontent.com/<owner>/<repo>/HEAD/` prefix built from this
 * package's own slug, so another repo's raw URL — content we neither own nor
 * tag — never moves.
 *
 * Covers every form a ref actually takes: markdown images, links and
 * reference-style definitions, plus raw-HTML `src` and `srcset` attributes —
 * anywhere they occur, including inside tables, footnotes, blockquotes and list
 * items. Unrelated absolute refs (the example.invalid badge, any https link)
 * are untouched, and the rewrite is idempotent: a pinned ref has neither a
 * leading `assets/` nor a `HEAD` segment left to match.
 *
 * Parsed, not pattern-matched. The README goes through a position-tracked GFM
 * mdast parse and every edit lands on a parser-reported byte offset, so an
 * `assets/` lookalike inside a fenced code block or an inline code span is
 * CONTENT and stays as written — the string rewrite this replaces pinned those
 * too, corrupting a README that documents its own badge markup. Raw HTML
 * arrives as an opaque `html` node whose source slice goes through parse5 with
 * source locations on, so only real attribute values move. No serializer
 * round-trip — untouched bytes stay byte-identical. Pure.
 *
 * One deliberate limit: a `srcset` CANDIDATE LIST (`assets/a.png 1x, …`) pins
 * only its first candidate, matching what the vowen's single-candidate
 * `<source srcset>` usage needs.
 */
export function pinReadmeAssets(
  readme: string,
  slug: string,
  ref: string,
): string {
  const pinnedBase = rawBaseUrl(slug, ref)
  const headBase = rawBaseUrl(slug, RAW_HEAD_REF)
  const edits: SourceEdit[] = []
  for (const { offset, value } of readmeAssetRefs(readme)) {
    // A relative ref GAINS the base (an insertion, end === start); a HEAD ref
    // SWAPS its whole `…/HEAD/` prefix for the pinned one (a replacement).
    // Same destination either way, so one edit list covers both.
    if (value.startsWith(RELATIVE_PREFIX)) {
      edits.push({ end: offset, start: offset, text: pinnedBase })
    } else if (value.startsWith(headBase)) {
      edits.push({
        end: offset + headBase.length,
        start: offset,
        text: pinnedBase,
      })
    }
  }
  return replaceRanges(readme, edits)
}

/**
 * One asset ref the pin considers, and where its value starts in the README.
 */
export interface ReadmeAssetRef {
  // Byte offset in the README where the ref's text begins.
  offset: number
  // The ref exactly as written.
  value: string
}

/**
 * Every ref in `readme` that the pin is able to rewrite: the url of a markdown
 * image, link or reference-style definition, and the value of a raw-HTML `src`
 * or `srcset` — anywhere they occur, including inside tables, footnotes,
 * blockquotes and list items.
 *
 * This is the single definition of "a ref" that both [`pinReadmeAssets`] and
 * the check guarding its output read, so a shape one can see and the other
 * cannot is not expressible. A ref inside a fenced code block or an inline
 * code span is CONTENT, not a ref, and never appears here. Pure.
 */
export function readmeAssetRefs(readme: string): ReadmeAssetRef[] {
  const refs: ReadmeAssetRef[] = []
  for (const node of walkMarkdown(parseMarkdown(readme))) {
    if (
      node.type === 'definition' ||
      node.type === 'image' ||
      node.type === 'link'
    ) {
      const offset = urlOffset(readme, node)
      if (offset !== undefined) {
        refs.push({ offset, value: node.url })
      }
    } else if (node.type === 'html') {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (start === undefined || end === undefined) {
        continue
      }
      for (const attr of htmlAttributeValues(readme.slice(start, end), name =>
        PINNED_ATTRS.has(name),
      )) {
        refs.push({ offset: start + attr.offset, value: attr.value })
      }
    }
  }
  return refs
}

// A full `git commit` sha — the only thing we'll pin a raw URL to besides the
// tag name itself.
// oxlint-disable-next-line vowen/require-regex-comment -- described above
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/

/**
 * The commit sha the local tag `tag` points at, or undefined when the tag
 * doesn't exist, or the sha can't be read. Probes existence first with
 * `show-ref --verify --quiet` — silent on both streams, so the EXPECTED
 * missing-tag case (a dry-run pack, `--direct` mode) doesn't spray a
 * `fatal: ambiguous argument` into the publish output (runCapture inherits
 * stderr by design). `git rev-list -n1` then PEELS annotated tags to their
 * commit — `rev-parse` would return the tag object's own sha, which
 * raw.githubusercontent does not serve.
 */
export async function resolveTagCommitSha(
  rootPath: string,
  tag: string,
): Promise<string | undefined> {
  const probe = await runCapture(
    'git',
    ['show-ref', '--tags', '--verify', '--quiet', `refs/tags/${tag}`],
    rootPath,
  )
  if (probe.code !== 0) {
    return undefined
  }
  const r = await runCapture('git', ['rev-list', '-n1', tag], rootPath)
  const sha = r.stdout.trim()
  return r.code === 0 && COMMIT_SHA_RE.test(sha) ? sha : undefined
}

export interface PinTarget {
  expectedCommitSha?: string | undefined
  // Repo-root-relative README path (default 'README.md').
  readmePath?: string | undefined
  // package.json `repository` (string or { url }).
  repository: string | { url?: string | undefined } | undefined
  // Injectable tag→commit-sha resolver (tests); defaults to
  // resolveTagCommitSha (a real `git rev-list -n1` in rootPath).
  resolveTagSha?:
    | ((rootPath: string, tag: string) => Promise<string | undefined>)
    | undefined
  // Repo root the README + pack run from.
  rootPath: string
  // The release version being published (bare, e.g. '1.2.3'); pinned to tag
  // `v<version>`.
  version: string
}

/**
 * Temporarily pin README assets to `v<version>` while packing and restore the
 * original bytes afterward. An expected publish commit rejects an existing
 * tag at a different commit; ordinary development packs need no HEAD match.
 */
export async function withPinnedReadme<T>(
  target: PinTarget,
  fn: (pinned: boolean) => Promise<T>,
): Promise<T> {
  const readmePath = path.join(
    target.rootPath,
    target.readmePath ?? 'README.md',
  )
  const slug = parseGitHubSlug(target.repository)
  let original: string | undefined
  if (slug) {
    try {
      original = readFileSync(readmePath, 'utf8')
    } catch {
      original = undefined
    }
  }
  if (original === undefined) {
    // Not pinnable (no slug or no README) — publish the artifact as-is.
    return await fn(false)
  }
  const tagName = `v${target.version}`
  const resolveSha = target.resolveTagSha ?? resolveTagCommitSha
  const tagCommit = await resolveSha(target.rootPath, tagName)
  if (
    target.expectedCommitSha &&
    tagCommit &&
    tagCommit !== target.expectedCommitSha
  ) {
    throw new Error(
      `Release tag mismatch while pinning README at ${readmePath}: ${tagName} resolves to ${tagCommit}, expected ${target.expectedCommitSha}. Restore the release tag to the staged content commit before publishing.`,
    )
  }
  const pinnedReadme = pinReadmeAssets(original, slug!, tagName)
  if (pinnedReadme === original) {
    // No pinnable asset refs — skip the write/restore churn.
    return await fn(false)
  }
  writeThroughMirrorLock(readmePath, pinnedReadme)
  try {
    return await fn(true)
  } finally {
    writeThroughMirrorLock(readmePath, original)
  }
}
