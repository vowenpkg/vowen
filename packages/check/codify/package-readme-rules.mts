/**
 * @file Pure markdown and archetype rule evaluators for `@vowen/*` package
 *   READMEs.
 */

import { measureReadability } from './readability.mts'

export type PackageReadmeArchetype =
  | 'cli'
  | 'preset'
  | 'library'
  | 'scanner'
  | 'plugin'
  | 'native-leaf'

export interface PackageManifestInput {
  readonly name: string
  readonly description?: string | undefined
  readonly bin?: string | Readonly<Record<string, string>> | undefined
  readonly exports?: unknown
  readonly os?: readonly string[] | undefined
  readonly cpu?: readonly string[] | undefined
}

export type PackageReadmeRule =
  | 'readme-missing-h1'
  | 'readme-multiple-h1'
  | 'readme-h1-mismatch'
  | 'readme-word-budget'
  | 'readme-missing-install'
  | 'readme-missing-archetype-section'
  | 'readme-missing-license'
  | 'readme-contributor-command'
  | 'readme-relative-link'
  | 'readme-em-dash'
  | 'readme-long-parenthetical'
  | 'readme-style-violation'
  | 'readme-readability'
  | 'readme-duplicate-code-block'
  | 'readme-undocumented-export'
  | 'readme-unpinned-head-ref'
  | 'readme-plugin-missing-host-wiring'
  | 'readme-gate-missing-cli-flow'

export interface PackageReadmeViolation {
  readonly file: string
  readonly line: number
  readonly rule: PackageReadmeRule
  readonly message: string
}

const ARCHETYPE_WORD_BUDGETS: Readonly<Record<PackageReadmeArchetype, number>> =
  {
    'native-leaf': 40,
    preset: 120,
    scanner: 120,
    plugin: 120,
    library: 150,
    cli: 220,
  }

const MAX_FK_GRADE = 6.9
const MAX_SENTENCE_WORDS = 22
const MIN_PROSE_WORDS_FOR_FK = 20

const CONTRIBUTOR_CMD_RE =
  /\b(?:cargo\s+(?:test|clippy|build)|pnpm\s+(?:build|test|snapshot):)/u
const MD_LINK_RE = /!?\[[^\]]*\]\(([^)\s]+)\)/gu
const RAW_HEAD_REF_RE =
  /https:\/\/raw\.githubusercontent\.com\/[^/\s]+\/[^/\s]+\/HEAD\//u

const STYLE_PATTERNS: ReadonlyArray<{
  readonly re: RegExp
  readonly msg: string
}> = [
  {
    re: /\b(?:e\.g\.|i\.e\.|etc\.|et\s+al\.)/iu,
    msg: 'Avoid Latin abbreviations (e.g., i.e., etc.); use plain English.',
  },
  {
    re: /\b(?:simply|easily|obviously|trivially|effortlessly)\b/iu,
    msg: 'Avoid minimizing words (simply, easily, obviously).',
  },
  {
    re: /\bjust\s+(?:run|call|use|add|pass|set|import|install|open|copy)\b/iu,
    msg: 'Avoid "just <verb>"; use a direct imperative.',
  },
  {
    re: /\blet['’]s\b/iu,
    msg: 'Avoid "let\'s"; address the reader directly.',
  },
  {
    re: /\[(?:click\s+here|here)\]\(/iu,
    msg: 'Avoid bare [here] / [click here] links.',
  },
]

const HOST_WIRING_CHECKS: ReadonlyArray<{
  readonly match: string
  readonly re: RegExp
  readonly hint: string
}> = [
  {
    match: 'opencode',
    re: /\bopencode\.json\b|\bopencode\s+plugin\s+add\b/u,
    hint: 'opencode.json or "opencode plugin add"',
  },
  {
    match: 'claude',
    re: /--plugin-dir|\/plugin\b/u,
    hint: '"claude --plugin-dir" or "/plugin"',
  },
  { match: 'bun', re: /\bbunfig\.toml\b/u, hint: 'bunfig.toml' },
  {
    match: 'aube',
    re: /\baube-workspace\.yaml\b/u,
    hint: 'aube-workspace.yaml',
  },
]

function makeViolation(
  file: string,
  line: number,
  rule: PackageReadmeRule,
  message: string,
): PackageReadmeViolation {
  return { file, line, rule, message }
}

export function stripFencedBlocks(markdown: string): string {
  return markdown.replace(/```[\s\S]*?```/gu, match =>
    match.replace(/[^\n]/gu, ''),
  )
}

function stripInlineCode(text: string): string {
  return text.replace(/`[^`\n]+`/gu, '')
}

function countWords(text: string): number {
  const trimmed = text.trim()
  return trimmed ? trimmed.split(/\s+/u).length : 0
}

export function checkHeadingRules(
  pkgName: string,
  relPath: string,
  lines: readonly string[],
): PackageReadmeViolation[] {
  const out: PackageReadmeViolation[] = []
  const h1s: Array<{ readonly line: number; readonly text: string }> = []
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const m = /^#\s+(.+?)\s*$/u.exec(lines[i]!)
    if (m?.[1]) {
      h1s.push({ line: i + 1, text: m[1].trim() })
    }
  }
  if (h1s.length === 0) {
    return [
      makeViolation(
        relPath,
        1,
        'readme-missing-h1',
        `README must start with "# ${pkgName}".`,
      ),
    ]
  }
  if (h1s.length > 1) {
    out.push(
      makeViolation(
        relPath,
        h1s[1]!.line,
        'readme-multiple-h1',
        'README must have only one top-level # heading.',
      ),
    )
  }
  if (h1s[0]!.text !== pkgName) {
    out.push(
      makeViolation(
        relPath,
        h1s[0]!.line,
        'readme-h1-mismatch',
        `H1 "${h1s[0]!.text}" must match package name "${pkgName}".`,
      ),
    )
  }
  return out
}

export function checkStructureRules(
  archetype: PackageReadmeArchetype,
  relPath: string,
  stripped: string,
  markdown: string,
): PackageReadmeViolation[] {
  const out: PackageReadmeViolation[] = []
  const words = countWords(markdown)
  const budget = ARCHETYPE_WORD_BUDGETS[archetype]
  if (words > budget) {
    out.push(
      makeViolation(
        relPath,
        1,
        'readme-word-budget',
        `${words} words exceeds ${archetype} budget of ${budget} words.`,
      ),
    )
  }
  if (archetype === 'native-leaf') {
    return out
  }
  const requiredSections: ReadonlyArray<[RegExp, PackageReadmeRule, string]> = [
    [
      /^##\s+Install\b/imu,
      'readme-missing-install',
      'Missing "## Install" section.',
    ],
    [
      /^##\s+Usage\b/imu,
      'readme-missing-archetype-section',
      `Missing "## Usage" section for ${archetype} package.`,
    ],
    [
      /^##\s+License\b/imu,
      'readme-missing-license',
      'Missing "## License" section.',
    ],
  ]
  for (const [re, rule, msg] of requiredSections) {
    if (!re.test(stripped)) {
      out.push(makeViolation(relPath, 1, rule, msg))
    }
  }
  return out
}

export function checkLineProseAndLinks(
  relPath: string,
  lineNo: number,
  line: string,
  rawLine: string,
  mode: 'source' | 'packed',
): PackageReadmeViolation[] {
  const out: PackageReadmeViolation[] = []
  if (CONTRIBUTOR_CMD_RE.test(rawLine)) {
    out.push(
      makeViolation(
        relPath,
        lineNo,
        'readme-contributor-command',
        'Avoid internal contributor/build commands in published package READMEs.',
      ),
    )
  }
  const proseLine = stripInlineCode(line)
  if (proseLine.includes('—')) {
    out.push(
      makeViolation(
        relPath,
        lineNo,
        'readme-em-dash',
        'Avoid em-dashes (—); use a colon or short sentence.',
      ),
    )
  }
  if (/\([^)]{20,}\)/u.test(proseLine.replace(/\[[^\]]*\]\([^)]*\)/gu, ''))) {
    out.push(
      makeViolation(
        relPath,
        lineNo,
        'readme-long-parenthetical',
        'Avoid long parenthetical asides; use a short sentence.',
      ),
    )
  }
  for (const { re, msg } of STYLE_PATTERNS) {
    if (re.test(proseLine)) {
      out.push(makeViolation(relPath, lineNo, 'readme-style-violation', msg))
      break
    }
  }
  for (const match of line.matchAll(MD_LINK_RE)) {
    const target = match[1]!.split('#')[0]!.split('?')[0]!
    if (target && !/^(?:https?:|mailto:|data:|\/)/iu.test(target)) {
      out.push(
        makeViolation(
          relPath,
          lineNo,
          'readme-relative-link',
          `Relative link "${target}" breaks on npmjs.com; use a full https:// URL.`,
        ),
      )
    }
  }
  if (mode === 'packed' && RAW_HEAD_REF_RE.test(proseLine)) {
    out.push(
      makeViolation(
        relPath,
        lineNo,
        'readme-unpinned-head-ref',
        'Packed README retains an unpinned /HEAD/ raw GitHub URL.',
      ),
    )
  }
  return out
}

export function checkExportDocs(
  pkg: PackageManifestInput,
  relPath: string,
  stripped: string,
  markdown: string,
): PackageReadmeViolation[] {
  if (
    !/^##\s+Exports\b/imu.test(stripped) ||
    !pkg.exports ||
    typeof pkg.exports !== 'object' ||
    Array.isArray(pkg.exports)
  ) {
    return []
  }
  const out: PackageReadmeViolation[] = []
  for (const key of Object.keys(pkg.exports as Record<string, unknown>)) {
    if (key === '.' || key === './package.json') {
      continue
    }
    const subpath = `${pkg.name}${key.slice(1)}`
    if (!markdown.includes(subpath)) {
      out.push(
        makeViolation(
          relPath,
          1,
          'readme-undocumented-export',
          `Export "${subpath}" is missing from ## Exports.`,
        ),
      )
    }
  }
  return out
}

export function checkReadabilityAndDupes(
  relPath: string,
  stripped: string,
  markdown: string,
): PackageReadmeViolation[] {
  const out: PackageReadmeViolation[] = []
  const metrics = measureReadability(markdown)
  if (
    metrics.words >= MIN_PROSE_WORDS_FOR_FK &&
    metrics.gradeLevel > MAX_FK_GRADE
  ) {
    out.push(
      makeViolation(
        relPath,
        1,
        'readme-readability',
        `Flesch-Kincaid grade ${metrics.gradeLevel} exceeds ${MAX_FK_GRADE} (3rd-6th grade target).`,
      ),
    )
  }
  const proseNoHeadings = stripped
    .split('\n')
    .filter(l => !/^\s*#/u.test(l))
    .join(' ')
  for (const sent of proseNoHeadings.split(/[.!?]+/u)) {
    const w = countWords(stripInlineCode(sent))
    if (w > MAX_SENTENCE_WORDS) {
      out.push(
        makeViolation(
          relPath,
          1,
          'readme-readability',
          `Sentence has ${w} words (max ${MAX_SENTENCE_WORDS} for 3rd-grade readability).`,
        ),
      )
      break
    }
  }
  const seenBlocks = new Set<string>()
  for (const match of markdown.matchAll(/```[^\n]*\n([\s\S]*?)```/gu)) {
    const body = match[1]!.trim()
    if (!body) {
      continue
    }
    if (seenBlocks.has(body)) {
      out.push(
        makeViolation(
          relPath,
          1,
          'readme-duplicate-code-block',
          'Duplicate fenced code block in README.',
        ),
      )
      break
    }
    seenBlocks.add(body)
  }
  return out
}

export function checkHostWiring(
  pkgName: string,
  archetype: PackageReadmeArchetype,
  relPath: string,
  markdown: string,
): PackageReadmeViolation[] {
  if (archetype !== 'scanner' && archetype !== 'plugin') {
    return []
  }
  const spec = HOST_WIRING_CHECKS.find(c => pkgName.includes(c.match))
  if (!spec || spec.re.test(markdown)) {
    return []
  }
  return [
    makeViolation(
      relPath,
      1,
      'readme-plugin-missing-host-wiring',
      `Document host wiring (${spec.hint}) instead of only JS imports.`,
    ),
  ]
}

export function checkGateCliFlow(
  pkgName: string,
  archetype: PackageReadmeArchetype,
  relPath: string,
  markdown: string,
): PackageReadmeViolation[] {
  if (archetype !== 'preset') {
    return []
  }
  const domain = pkgName.replace(/^@vowen\//u, '')
  const escaped = domain.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  const hasSetup = new RegExp(
    `vowen\\s+setup\\s+(?:[^\\n]*?\\s)?--presets(?:\\s+|=)["']?(?:[\\w/-]+,)*${escaped}(?=$|[\\s,/'"\`])`,
    'u',
  ).test(markdown)
  if (hasSetup && /\bpinned\b/iu.test(markdown)) {
    return []
  }
  return [
    makeViolation(
      relPath,
      1,
      'readme-gate-missing-cli-flow',
      `Gate README must document "vowen setup --presets ${domain}" and pinned dev dependency.`,
    ),
  ]
}
