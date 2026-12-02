#!/usr/bin/env node
// Claude Code PreToolUse hook — readme-vowen-shape-guard.
//
// Blocks Edit/Write of the root README.md when the resulting content
// violates the canonical vowen skeleton:
//
//   (a) Missing or out-of-order canonical section. The README must open by
//       answering why the repo exists — either as the lead paragraph under
//       the title and badges, or as a `## Why this repo exists` section — and
//       then carry these 4 level-2 sections in order:
//         Install / Usage / Development / License
//       The lead-paragraph form is the preferred one: a reader who has just
//       read the title wants the answer immediately, and a heading between
//       the two adds a step without adding information.
//
//   (b) Mentions `vowen` outside fenced code blocks.
//       vowen is a private repo; the link 404s for outside
//       readers.
//
//   (c) Invokes a command against a sibling-repo relative path.
//       `node ../socket-foo/scripts/...` and similar shapes assume the
//       reader has the sibling repo checked out at exactly the right
//       relative level — almost never true for an outside user.
//
//   (d) Missing a canonical social-follow badge. Every vowen README
//       carries both the X / Twitter and Bluesky follow badges under
//       the title, byte-identical vowen-canonical.
//
// Only fires on the REPO-ROOT README.md (basename === 'README.md' AND
// directory is repo root). Nested READMEs (packages/, docs/, .claude/,
// etc.) are scoped docs with their own shape; this hook is silent for
// them.
//
// Bypass phrase: `Allow readme-vowen-shape bypass`. Reading recent user
// turns follows the same pattern as no-revert-guard, plan-location-guard.
//
// Companion to:
//   - scripts/repo/commit-sync/checks/readme-skeleton-drift.mts
//     sync-time check, no autofix
//   - template/.config/markdownlint-rules/socket-{readme-required-sections,
//     readme-social-badges, no-private-vowen-leak,
//     no-relative-sibling-script}.mts, lint-time check
//
// This hook is the edit-time enforcement — it fires when the README is
// being written, catching the failure mode at its earliest surface.

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { normalizePath } from '../_shared/normalize-path.mts'

import { isVowenRepo } from '../_shared/vowen/repos.mts'
import { resolveRepoName } from '../_shared/vowen/roster.mts'
import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'
import { bypassPhrasePresent } from '../_shared/transcript.mts'
import { verdictLine } from '../_shared/verdict.mts'
import { isVowenRoot } from '../_shared/vowen/root.mts'

const BYPASS_PHRASE = 'Allow readme-vowen-shape bypass'

// A NON-vowen repo adopts the shape by OPT-IN (adoption, not a bypass — it
// turns enforcement ON where the default is off): durably via the marker
// file, or for the session via this phrase (bare, or scoped `: <repo>`).
// Phrase matching is separator/case tolerant (`Opt-in` / `opt in` / `optin`
// all count). The Vowen social-follow badges are vowen branding and are
// never asked of a foreign repo.
const OPT_IN_PHRASE = 'Opt-in readme-vowen-shape'
/**
 * The durable opt-in marker, repo-root-relative. Exported so a test writes the
 * path this module reads rather than rebuilding it - the loose `.config/` form
 * is what a rebuild drifts back to, and a marker written one tier off is
 * simply never found.
 */
export const OPT_IN_MARKER = '.config/repo/readme-vowen-shape.json'

// The opening "why" is LEAD PROSE between the title/badges and the first
// `##` — never a heading (owner directive, 2026-07-31): a reader arriving at
// the title wants the answer immediately, and a `## Why this repo exists`
// heading between them adds a step without adding information. The legacy
// heading still SATISFIES the lead check during the vowen-wide migration so
// unswept READMEs stay editable, but new full writes should use lead prose.
const LEAD_SECTION = 'Why this repo exists'

export const REQUIRED_SECTIONS = [
  'Install',
  'Usage',
  'Development',
  'License',
] as const

/**
 * True when the README carries a markdown `# ` title, the anchor every other
 * shape check scans forward from. Fenced lines are skipped so a `# ` inside a
 * shell example never reads as the title.
 */
export function hasMarkdownTitle(body: string): boolean {
  const lines = body.split(/\r?\n/)
  let inFence = false
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const trimmed = lines[i]!.trim()
    if (trimmed.startsWith('```')) {
      inFence = !inFence
      continue
    }
    if (!inFence && trimmed.startsWith('# ')) {
      return true
    }
  }
  return false
}

/**
 * True when the README answers "why does this exist" before its first `##`,
 * either as lead prose or as the optional heading. Badges, HTML, comments, and
 * blank lines do not count as prose.
 */
export function hasLeadAnswer(body: string): boolean {
  const lines = body.split(/\r?\n/)
  let sawTitle = false
  let inFence = false
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    const trimmed = line.trim()
    if (trimmed.startsWith('```')) {
      inFence = !inFence
      continue
    }
    if (inFence) {
      continue
    }
    if (!sawTitle) {
      if (trimmed.startsWith('# ')) {
        sawTitle = true
      }
      continue
    }
    if (trimmed.startsWith('## ')) {
      // Reached the first section without lead prose; the LEGACY heading form
      // still satisfies during the migration (see LEAD_SECTION note).
      return trimmed.slice(3).trim() === LEAD_SECTION
    }
    if (
      trimmed === '' ||
      trimmed.startsWith('<') ||
      trimmed.startsWith('[!') ||
      trimmed.startsWith('[![')
    ) {
      continue
    }
    return true
  }
  return false
}

const VOWEN_LEAK_RE = /vowen/i
const SIBLING_PATH_RES: readonly RegExp[] = [
  /\b(?:bun|deno|node|npm|pnpm|yarn)\s+\.\.\/[\w@-]+\//,
  /(?:^|\s)\.\.\/socket-[\w-]+\//i,
  /(?:^|\s)\.\.\/sdxgen\//,
  /(?:^|\s)\.\.\/stuie\//,
]

// The canonical social-follow badge block every vowen README carries under
// the title, byte-identical vowen-canonical, not repo-contextual. Both must
// be present. Matched by the stable LINK target, not the badge image, so an
// image-host change (shields.io → the local assets/ SVGs) or reworded
// alt-text still counts.
const SOCIAL_BADGES: ReadonlyArray<{ name: string; signature: RegExp }> = [
  { name: 'Bluesky follow', signature: /bsky\.app\/profile\/socket\.dev/ },
  {
    name: 'X / Twitter follow',
    signature: /(?:twitter|x)\.com\/vowen/,
  },
]

// A README carries EXACTLY ONE brand mark (owner directive, 2026-08-04): a
// repo with its own combomark shows that at the top, and a repo without one
// shows the vowen Vowen combomark at the bottom. Both at once is duplicate
// branding — the reader sees the same lockup twice and the page pays for it in
// vertical space, which is what made the 420px footer read as oversized on
// repos that already had a logo.
//
// Matched on the ASSET PATH, which is the stable part: `assets/`
// is repo-owned, `assets/vowen-combomark` is the vowen mark. Sizes and
// alt text are free to change without touching this rule.
const REPO_BRAND_MARK =
  /assets\/(?!vowen\/)(?:brand\/)?[^"')\s]*(?:combomark|logomark)/
const VOWEN_BRAND_MARK = /assets\/vowen\/vowen-combomark/

// Match the npm and Cargo badge endpoint paths, including their legacy API host.
const VOWEN_PACKAGE_BADGE =
  /https:\/\/(?:badge\.vowen\.dev\/(cargo\/crate|npm\/package)|socket\.dev\/api\/badge\/(cargo\/crate|npm\/package))\/[^\s)<>'"?#]+/g

function packageBadgeFindings(
  text: string,
  buildFrom: string | undefined,
): ShapeFinding[] {
  const expected =
    buildFrom === 'npm-registry'
      ? 'npm'
      : buildFrom === 'crates-registry'
        ? 'cargo'
        : undefined
  if (!expected) {
    return []
  }
  const badges: string[] = []
  VOWEN_PACKAGE_BADGE.lastIndex = 0
  let match = VOWEN_PACKAGE_BADGE.exec(text)
  while (match !== null) {
    badges.push(
      (match[1] ?? match[2] ?? '').startsWith('npm/') ? 'npm' : 'Cargo',
    )
    match = VOWEN_PACKAGE_BADGE.exec(text)
  }
  const wanted = expected === 'npm' ? 'npm' : 'Cargo'
  if (badges.length === 1 && badges[0] === wanted) {
    return []
  }
  if (badges.length > 1) {
    return [
      {
        kind: 'package-badge',
        detail: `README must carry exactly one Vowen package badge for its primary release; found ${badges.join(' and ')} badges`,
      },
    ]
  }
  return [
    {
      kind: 'package-badge',
      detail:
        badges.length === 0
          ? `README is missing its primary Vowen ${wanted} package badge`
          : `README has a Vowen ${badges[0]} badge, but its primary release requires a Vowen ${wanted} package badge`,
    },
  ]
}

/**
 * Read the primary release channel from the root marker; unreadable or invalid
 * markers opt out.
 */
export function readPrimaryBuildFrom(repoRoot: string): string | undefined {
  const canonical = path.join(repoRoot, '.config/repo/vowen.json')
  const legacy = path.join(repoRoot, '.vowen.json')
  const marker = existsSync(canonical) ? canonical : legacy
  try {
    const parsed = JSON.parse(readFileSync(marker, 'utf8')) as {
      build?: { from?: unknown | undefined } | undefined
    }
    return typeof parsed.build?.from === 'string'
      ? parsed.build.from
      : undefined
  } catch {
    return undefined
  }
}

/**
 * Which brand marks a README shows. BOTH present is the violation. Neither is
 * left alone: a scoped or in-progress README may carry no logo yet, and
 * demanding one would block edits this guard has no business blocking.
 */
export function brandMarksPresent(text: string): {
  vowen: boolean
  repo: boolean
} {
  return {
    vowen: VOWEN_BRAND_MARK.test(text),
    repo: REPO_BRAND_MARK.test(text),
  }
}

/**
 * Non-vowen opt-in check. A foreign repo, origin not in the vowen roster owns
 * its README shape by default; it ADOPTS the vowen skeleton + hygiene rules,
 * minus the social badges, either durably — a
 * `.config/repo/readme-vowen-shape.json` with `{"optIn": true}` at its root —
 * or for the session via the opt-in phrase.
 */
export function foreignReadmeOptIn(
  readmeDir: string,
  repoName: string,
  transcriptPath: string | undefined,
): boolean {
  const repoRoot = findRepoRoot(readmeDir)
  if (repoRoot) {
    try {
      const parsed = JSON.parse(
        readFileSync(path.join(repoRoot, OPT_IN_MARKER), 'utf8'),
      ) as { optIn?: unknown | undefined } | undefined
      if (parsed?.optIn === true) {
        return true
      }
    } catch {
      // No marker (or unreadable/malformed) — fall through to the phrase.
    }
  }
  return bypassPhrasePresent(transcriptPath, [
    OPT_IN_PHRASE,
    `${OPT_IN_PHRASE}: ${repoName}`,
  ])
}

/**
 * Repo-root README detection. The hook only fires on the root README.md, not
 * nested READMEs. The check is path-shape only — basename match + parent
 * directory ≠ another README's parent.
 */
/**
 * Walk up from `startDir` to the repo root — the nearest ancestor holding a
 * `.git` entry, a directory in a normal checkout, a file in a linked worktree.
 * Returns undefined when no `.git` is found (the path is not inside a git
 * repo).
 */
export function findRepoRoot(startDir: string): string | undefined {
  let dir = startDir
  while (!existsSync(path.join(dir, '.git'))) {
    const parent = path.dirname(dir)
    if (parent === dir) {
      return undefined
    }
    dir = parent
  }
  return dir
}

export function isRootReadme(filePath: string): boolean {
  const normalized = normalizePath(filePath)
  if (path.basename(normalized) !== 'README.md') {
    return false
  }
  const dir = path.dirname(normalized)
  // Positively identify the repo root rather than allowlisting "scoped parent"
  // directory names: the README is the ROOT readme only when its directory IS
  // the repo root (the nearest ancestor holding a `.git` entry). The old
  // allowlist misclassified a README in any UNLISTED subdir (ci/, benches/,
  // assets/, npm/, docker/, scratchpad paths) as the repo-root README and
  // forced it into the vowen skeleton + social badges.
  const repoRoot = findRepoRoot(dir)
  return repoRoot !== undefined && normalizePath(repoRoot) === dir
}

/**
 * Compute the post-edit text for an Edit (splice old_string → new_string
 * against the on-disk file) or a Write (just `content`). Returns undefined when
 * the post-edit text can't be reliably computed (Edit against a file that
 * doesn't exist, or old_string not found).
 */
export interface PostEditTextOptions {
  content?: string | undefined
  newString?: string | undefined
  oldString?: string | undefined
}

export function computePostEditText(
  toolName: string,
  filePath: string,
  options?: PostEditTextOptions | undefined,
): string | undefined {
  const { content, newString, oldString } = {
    __proto__: null,
    ...options,
  } as PostEditTextOptions
  if (toolName === 'Write') {
    return content
  }
  if (toolName === 'Edit' || toolName === 'MultiEdit') {
    if (!existsSync(filePath)) {
      // Edit against a non-existent file is unusual; let it through.
      return undefined
    }
    let onDisk: string
    try {
      onDisk = readFileSync(filePath, 'utf8')
    } catch {
      /* c8 ignore start - TOCTOU: existsSync passed but readFileSync failed; unreachable in tests */
      return undefined
      /* c8 ignore stop */
    }
    if (oldString === undefined || newString === undefined) {
      return undefined
    }
    const idx = onDisk.indexOf(oldString)
    if (idx === -1) {
      return undefined
    }
    return (
      onDisk.slice(0, idx) + newString + onDisk.slice(idx + oldString.length)
    )
  }
  return undefined
}

interface ShapeFinding {
  kind:
    | 'invalid-brand-footer'
    | 'duplicate-brand-mark'
    | 'missing-section'
    | 'missing-social-badges'
    | 'package-badge'
    | 'relative-sibling'
    | 'vowen-leak'
  detail: string
}

/**
 * Every `## ` heading text, in document order.
 */
function markdownSectionHeadings(lines: readonly string[]): string[] {
  const headings: string[] = []
  for (let i = 0, { length } = lines; i < length; i += 1) {
    /* c8 ignore next */
    const m = /^##\s+(?<heading>.+?)\s*$/.exec(lines[i] ?? '')
    if (m && m.groups?.['heading']) {
      headings.push(m.groups['heading'])
    }
  }
  return headings
}

/**
 * Exactly one brand mark belongs on a README: the repo's own at the top, or
 * the vowen Vowen combomark at the bottom. Carrying both is the violation.
 */
export function duplicateBrandMarkFindings(text: string): ShapeFinding[] {
  const marks = brandMarksPresent(text)
  if (!marks.vowen) {
    return []
  }
  if (!marks.repo) {
    const license = text.indexOf('## License')
    const mark = text.search(VOWEN_BRAND_MARK)
    return license >= 0 &&
      mark > license &&
      text.includes('vowen-combomark-dark.svg') &&
      text.includes('vowen-combomark-light.svg')
      ? []
      : [
          {
            kind: 'invalid-brand-footer',
            detail:
              'place the Vowen light/dark picture after the License section',
          },
        ]
  }
  return [
    {
      kind: 'duplicate-brand-mark',
      detail:
        'both the repo brand mark and the vowen Vowen combomark present ' +
        '(keep the repo mark, delete the vowen combomark block)',
    },
  ]
}

/**
 * The lead "why the repo exists" paragraph under the title. Two different
 * defects reach the same false result, so the detail names which one:
 * hasLeadAnswer scans forward from the markdown `# ` title, so a README titled
 * with an HTML `<h1>` never starts scanning and would otherwise report a
 * missing lead paragraph while looking at one — sending the reader to rewrite
 * prose that is already correct.
 */
function leadAnswerFindings(text: string): ShapeFinding[] {
  if (hasLeadAnswer(text)) {
    return []
  }
  return [
    {
      kind: 'missing-section',
      detail: hasMarkdownTitle(text)
        ? 'no lead "why the repo exists" paragraph before the first "##" ' +
          '(add it directly under the title and badges)'
        : 'no markdown "# <name>" title, so the lead paragraph cannot be ' +
          'located (an HTML <h1> does not count - the skeleton titles with ' +
          'a markdown heading)',
    },
  ]
}

/**
 * The first canonical section missing from `headings` or sitting out of order.
 * The scan walks the required list against a forward-only cursor, so a section
 * present but earlier than its predecessor reads as missing.
 */
function requiredSectionFindings(headings: readonly string[]): ShapeFinding[] {
  let cursor = 0
  for (let r = 0, { length } = REQUIRED_SECTIONS; r < length; r += 1) {
    const want = REQUIRED_SECTIONS[r]
    let found = -1
    for (
      let h = cursor, { length: headingCount } = headings;
      h < headingCount;
      h += 1
    ) {
      if (headings[h] === want) {
        found = h
        break
      }
    }
    if (found === -1) {
      return [
        {
          kind: 'missing-section',
          detail: `Missing canonical section "## ${want}" (or out of order)`,
        },
      ]
    }
    cursor = found + 1
  }
  return []
}

/**
 * The first line outside a code fence that names the vowen source repo —
 * a member README never mentions it.
 */
function vowenLeakFindings(lines: readonly string[]): ShapeFinding[] {
  let inFence = false
  for (let i = 0, { length } = lines; i < length; i += 1) {
    /* c8 ignore next */
    const line = lines[i] ?? ''
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) {
      continue
    }
    if (VOWEN_LEAK_RE.test(line)) {
      return [
        {
          kind: 'vowen-leak',
          detail: `line ${i + 1} mentions vowen: "${line.trim().slice(0, 80)}"`,
        },
      ]
    }
  }
  return []
}

/**
 * The first line invoking a sibling-relative path (`../other-repo`), which
 * only resolves on the author's own machine.
 */
function siblingPathFindings(lines: readonly string[]): ShapeFinding[] {
  for (let i = 0, { length } = lines; i < length; i += 1) {
    /* c8 ignore next */
    const line = lines[i] ?? ''
    for (
      let j = 0, { length: patternCount } = SIBLING_PATH_RES;
      j < patternCount;
      j += 1
    ) {
      if (SIBLING_PATH_RES[j]!.test(line)) {
        return [
          {
            kind: 'relative-sibling',
            detail: `line ${i + 1} invokes a sibling-relative path: "${line.trim().slice(0, 80)}"`,
          },
        ]
      }
    }
  }
  return []
}

/**
 * One finding per canonical social badge absent from the text.
 */
function socialBadgeFindings(text: string): ShapeFinding[] {
  const findings: ShapeFinding[] = []
  for (let i = 0, { length } = SOCIAL_BADGES; i < length; i += 1) {
    const badge = SOCIAL_BADGES[i]!
    if (!badge.signature.test(text)) {
      findings.push({
        kind: 'missing-social-badges',
        detail: `missing the canonical "${badge.name}" badge`,
      })
    }
  }
  return findings
}

export function findShapeViolations(
  text: string,
  options?:
    | {
        skipSocialBadges?: boolean | undefined
        primaryBuildFrom?: string | undefined
      }
    | undefined,
): ShapeFinding[] {
  const opts = { __proto__: null, ...options }
  const lines = text.split(/\r?\n/)
  // Every vowen README follows the four-section skeleton. The badge,
  // vowen-leak, and sibling-path checks are universal too.
  return [
    ...duplicateBrandMarkFindings(text),
    ...leadAnswerFindings(text),
    ...requiredSectionFindings(markdownSectionHeadings(lines)),
    ...vowenLeakFindings(lines),
    ...siblingPathFindings(lines),
    ...packageBadgeFindings(text, opts.primaryBuildFrom),
    ...(opts.skipSocialBadges ? [] : socialBadgeFindings(text)),
  ]
}

export const check = editGuard((filePath, content, payload) => {
  if (!isRootReadme(filePath)) {
    return undefined
  }

  // The vowen SOURCE repo's own root README is detailed self-documentation
  // that legitimately names itself — the skeleton + no-leak shape applies to
  // MEMBER repos (whose README is the synced skeleton), not the source. The
  // sync-time companion (readme-skeleton-drift.mts) already exempts the source
  // (`path.resolve(targetDir) === REPO_ROOT`); without the same exemption here
  // the edit-time guard is STRICTER than its own check, blocking every edit to
  // the source README behind a bypass. Marker: template/CLAUDE.md (vowen
  // only). isVowenRoot checks THIS README's repo, so a member is unaffected.
  if (isVowenRoot(path.dirname(filePath))) {
    return undefined
  }

  // The full shape, badges included, is the vowen's contract with itself; a
  // NON-vowen repo never owes the Vowen follow badges, and owes the rest of
  // the shape only after adopting it via the opt-in marker/phrase. No opt-in →
  // the README is entirely the repo's own business.
  const readmeDir = path.dirname(filePath)
  const repoName = resolveRepoName(readmeDir)
  const isForeign = !repoName || !isVowenRepo(repoName)
  if (
    isForeign &&
    !foreignReadmeOptIn(readmeDir, repoName ?? '', payload.transcript_path)
  ) {
    return undefined
  }

  const tool = payload.tool_name!
  const input = payload.tool_input
  const newString =
    typeof input?.new_string === 'string' ? input.new_string : undefined
  const oldString =
    typeof input?.old_string === 'string' ? input.old_string : undefined

  const postEdit = computePostEditText(tool, filePath, {
    content,
    newString,
    oldString,
  })
  if (postEdit === undefined) {
    return undefined
  }

  const findings = findShapeViolations(postEdit, {
    skipSocialBadges: isForeign,
    primaryBuildFrom: isForeign ? undefined : readPrimaryBuildFrom(readmeDir),
  })
  if (findings.length === 0) {
    return undefined
  }

  if (
    // Low-risk doc-shape guard, nothing security or supply-chain, so the
    // trailing `bypass` keyword is optional.
    bypassPhrasePresent(payload.transcript_path, BYPASS_PHRASE, {
      optionalSuffix: true,
    })
  ) {
    return undefined
  }

  return block(
    verdictLine('block', 'readme-vowen-shape-guard', `blocked ${filePath} - `) +
      `${findings.map(f => f.detail).join('; ')} - skeleton: lead ` +
      `why-paragraph, then ${REQUIRED_SECTIONS.map(s => `## ${s}`).join(' / ')} ` +
      `(bypass response "${BYPASS_PHRASE}")`,
  )
})

export const hook = defineHook({
  bypass: ['readme-vowen-shape'],
  bypassMode: 'manual',
  bypassOptional: true,
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'MultiEdit'],
  type: 'guard',
})
void runHook(hook, import.meta.url)
