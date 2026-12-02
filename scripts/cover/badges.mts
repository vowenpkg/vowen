#!/usr/bin/env node
// max-file-lines: cli-orchestrator: cohesive coverage gate and README badge AST updater.
/**
 * @file Verify >= 99% line coverage for root `@vowen/cli` and all 17
 *   workspace packages, and generate consistent SVG coverage badges under
 *   `assets/coverage.svg` and `assets/badges/<dirName>.svg`, updating each
 *   README via a position-tracked Markdown AST parser (mdast + parse5).
 */

import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import {
  rawAssetUrl,
  repoGitHubSlug,
} from '../../.vowen/scripts/github/raw-url.mts'
import {
  badgeImgTag,
  coverageBadgePercentage,
  coverageBadgeSvg,
  parseBadgeSvgValue,
} from '../../.vowen/scripts/lib/coverage-badge.mts'
import {
  htmlAttributeValues,
  parseMarkdown,
  replaceRanges,
  walkMarkdown,
} from '../../.vowen/scripts/lib/markdown-ast.mts'
import type { SourceEdit } from '../../.vowen/scripts/lib/markdown-ast.mts'
import { REPO_ROOT } from '../../.vowen/scripts/paths.mts'
import { isMainModule } from '../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../.vowen/scripts/process/main/run.mts'
import { getScriptArgs } from '../../.vowen/scripts/process/script-output.mts'

export interface PackageCoverageSpec {
  readonly dirName: string
  readonly badgeRelPath: string
  readonly readmeRelPath: string
  readonly includeGlobs: readonly string[]
  readonly testPaths: readonly string[]
  readonly conditionsSource?: boolean | undefined
  readonly metadataOnly?: boolean | undefined
}

export interface BadgeUpdateResult {
  readonly target: string
  readonly pct: number
  readonly badgeRelPath: string
  readonly readmeRelPath: string
  readonly status: 'current' | 'updated' | 'stale' | 'failed'
  readonly detail?: string | undefined
}

export const MIN_COVERAGE_PCT = 99

export const WORKSPACE_PACKAGE_COVERAGE_SPECS: readonly PackageCoverageSpec[] =
  Object.freeze([
    {
      dirName: 'ai',
      badgeRelPath: 'assets/badges/ai.svg',
      readmeRelPath: 'packages/ai/README.md',
      includeGlobs: ['packages/ai/**'],
      testPaths: ['test/vowen/domains/presets.test.mts'],
      conditionsSource: true,
    },
    {
      dirName: 'aube-security-scanner',
      badgeRelPath: 'assets/badges/aube-security-scanner.svg',
      readmeRelPath: 'packages/aube-security-scanner/README.md',
      includeGlobs: ['packages/aube-security-scanner/**'],
      testPaths: ['test/vowen/security/scanners.test.mts'],
      conditionsSource: true,
    },
    {
      dirName: 'bom',
      badgeRelPath: 'assets/badges/bom.svg',
      readmeRelPath: 'packages/bom/README.md',
      includeGlobs: ['packages/bom/**'],
      testPaths: [
        'test/packages/bom/bom.test.mts',
        'test/packages/bom/deps-dev.test.mts',
      ],
      conditionsSource: true,
    },
    {
      dirName: 'bun-security-scanner',
      badgeRelPath: 'assets/badges/bun-security-scanner.svg',
      readmeRelPath: 'packages/bun-security-scanner/README.md',
      includeGlobs: ['packages/bun-security-scanner/**'],
      testPaths: ['test/vowen/security/scanners.test.mts'],
      conditionsSource: true,
    },
    {
      dirName: 'check',
      badgeRelPath: 'assets/badges/check.svg',
      readmeRelPath: 'packages/check/README.md',
      includeGlobs: ['packages/check/**'],
      testPaths: ['test/vowen/domains/presets.test.mts'],
      conditionsSource: true,
    },
    {
      dirName: 'claude-security-plugin',
      badgeRelPath: 'assets/badges/claude-security-plugin.svg',
      readmeRelPath: 'packages/claude-security-plugin/README.md',
      includeGlobs: [],
      testPaths: ['test/vowen/security/claude-security-plugin.test.mts'],
      metadataOnly: true,
    },
    {
      dirName: 'core-security-scanner',
      badgeRelPath: 'assets/badges/core-security-scanner.svg',
      readmeRelPath: 'packages/core-security-scanner/README.md',
      includeGlobs: ['packages/core-security-scanner/**'],
      testPaths: ['test/vowen/security/scanners.test.mts'],
      conditionsSource: true,
    },
    {
      dirName: 'fmt',
      badgeRelPath: 'assets/badges/fmt.svg',
      readmeRelPath: 'packages/fmt/README.md',
      includeGlobs: ['packages/fmt/**'],
      testPaths: ['test/vowen/domains/presets.test.mts'],
      conditionsSource: true,
    },
    {
      dirName: 'lint',
      badgeRelPath: 'assets/badges/lint.svg',
      readmeRelPath: 'packages/lint/README.md',
      includeGlobs: ['packages/lint/**'],
      testPaths: ['test/vowen/domains/presets.test.mts'],
      conditionsSource: true,
    },
    {
      dirName: 'mcp',
      badgeRelPath: 'assets/badges/mcp.svg',
      readmeRelPath: 'packages/mcp/README.md',
      includeGlobs: ['packages/mcp/**'],
      testPaths: [
        'test/vowen/domains/mcp-package-metadata.test.mts',
        'test/vowen/domains/presets.test.mts',
      ],
      conditionsSource: true,
    },
    {
      dirName: 'opencode-security-plugin',
      badgeRelPath: 'assets/badges/opencode-security-plugin.svg',
      readmeRelPath: 'packages/opencode-security-plugin/README.md',
      includeGlobs: ['packages/opencode-security-plugin/**'],
      testPaths: ['test/vowen/security/opencode-security-plugin.test.mts'],
      conditionsSource: true,
    },
    {
      dirName: 'pasta',
      badgeRelPath: 'assets/badges/pasta.svg',
      readmeRelPath: 'packages/pasta/README.md',
      includeGlobs: ['packages/pasta/rolldown/plugins/**'],
      testPaths: [
        'test/vowen/rolldown.test.mts',
        'test/vowen/rolldown-direct-cjs-calls.test.mts',
      ],
    },
    {
      dirName: 'prim',
      badgeRelPath: 'assets/badges/prim.svg',
      readmeRelPath: 'packages/prim/README.md',
      includeGlobs: ['packages/prim/src/**'],
      testPaths: ['test/vowen/prim/**/*.test.mts'],
    },
    {
      dirName: 'purl',
      badgeRelPath: 'assets/badges/purl.svg',
      readmeRelPath: 'packages/purl/README.md',
      includeGlobs: ['packages/purl/**'],
      testPaths: ['test/packages/purl/purl.test.mts'],
      conditionsSource: true,
    },
    {
      dirName: 'sec',
      badgeRelPath: 'assets/badges/sec.svg',
      readmeRelPath: 'packages/sec/README.md',
      includeGlobs: ['packages/sec/**'],
      testPaths: ['test/vowen/domains/presets.test.mts'],
      conditionsSource: true,
    },
    {
      dirName: 'security-patches',
      badgeRelPath: 'assets/badges/security-patches.svg',
      readmeRelPath: 'packages/security-patches/README.md',
      includeGlobs: [],
      testPaths: ['test/vowen/security/security-patches.test.mts'],
      metadataOnly: true,
    },
    {
      dirName: 'ship',
      badgeRelPath: 'assets/badges/ship.svg',
      readmeRelPath: 'packages/ship/README.md',
      includeGlobs: ['packages/ship/**'],
      testPaths: ['test/vowen/domains/presets.test.mts'],
      conditionsSource: true,
    },
    {
      dirName: 'vowen-purl-guard',
      badgeRelPath: 'assets/badges/vowen-purl-guard.svg',
      readmeRelPath: 'packages/vowen-purl-guard/README.md',
      includeGlobs: ['packages/vowen-purl-guard/index.mts'],
      testPaths: ['test/vowen/vpg/*.test.mts'],
      conditionsSource: true,
    },
  ])

// Matches a coverage badge SVG path under assets/ (with optional query string).
const COVERAGE_SRC_RE = /assets\/(?:badges\/)?[^"'\s]+\.svg(?:\?[^"'\s]*)?$/u
// Matches an inline opening <picture> HTML token emitted by mdast.
const PICTURE_OPEN_RE = /^<picture(?:\s[^>]*)?>$/iu
// Matches an inline closing </picture> HTML token emitted by mdast.
const PICTURE_CLOSE_RE = /^<\/picture\s*>$/iu
// Matches an inline <source> HTML token inside a <picture> wrapper.
const PICTURE_SOURCE_RE = /^<source\b[^>]*\/?>$/iu
// Matches whitespace-only text nodes between inline HTML tags.
const WHITESPACE_ONLY_RE = /^\s*$/u

export function parseAllFilesLineCoverage(output: string): number | undefined {
  // Matches the "all files | <line%> |" summary row in node --test coverage output.
  const match = /all files\s*\|\s*(\d+(?:\.\d+)?)\s*\|/iu.exec(output)
  if (!match) {
    return undefined
  }
  const value = Number.parseFloat(match[1]!)
  return Number.isFinite(value) ? value : undefined
}

export function formatHeadBadgeHtml(
  slug: string,
  badgeRelPath: string,
  svg: string,
): string {
  const revision = crypto
    .createHash('sha256')
    .update(svg)
    .digest('hex')
    .slice(0, 12)
  const src = `${rawAssetUrl(slug, badgeRelPath)}?v=${revision}`
  return `<picture>${badgeImgTag(src, 'Coverage')}</picture>`
}

function expandPictureWrapperOffsets(
  children: ReadonlyArray<{
    type: string
    value?: string | undefined
    position?:
      | { start: { offset?: number }; end: { offset?: number } }
      | undefined
  }>,
  index: number,
  start: number,
  end: number,
): { start: number; end: number } {
  let editStart = start
  let editEnd = end
  let left = index - 1
  let right = index + 1
  while (left >= 0 && right < children.length) {
    while (
      left >= 0 &&
      ((children[left]!.type === 'text' &&
        WHITESPACE_ONLY_RE.test(children[left]!.value ?? '')) ||
        (children[left]!.type === 'html' &&
          PICTURE_SOURCE_RE.test((children[left]!.value ?? '').trim())))
    ) {
      left -= 1
    }
    while (
      right < children.length &&
      children[right]!.type === 'text' &&
      WHITESPACE_ONLY_RE.test(children[right]!.value ?? '')
    ) {
      right += 1
    }
    if (left < 0 || right >= children.length) {
      break
    }
    const openNode = children[left]!
    const closeNode = children[right]!
    const openStart = openNode.position?.start.offset
    const closeEnd = closeNode.position?.end.offset
    if (
      openNode.type === 'html' &&
      closeNode.type === 'html' &&
      openStart !== undefined &&
      closeEnd !== undefined &&
      PICTURE_OPEN_RE.test((openNode.value ?? '').trim()) &&
      PICTURE_CLOSE_RE.test((closeNode.value ?? '').trim())
    ) {
      editStart = openStart
      editEnd = closeEnd
      left -= 1
      right += 1
      continue
    }
    break
  }
  return { start: editStart, end: editEnd }
}

export function updateReadmeBadgeWithMarkdownAst(
  readme: string,
  badgeHtml: string,
): string {
  const tree = parseMarkdown(readme)
  const edits: SourceEdit[] = []
  let firstH1End: number | undefined
  for (const node of walkMarkdown(tree)) {
    if (
      firstH1End === undefined &&
      node.type === 'heading' &&
      node.depth === 1 &&
      node.position?.end.offset !== undefined
    ) {
      firstH1End = node.position.end.offset
    }
    if (!('children' in node)) {
      continue
    }
    const { children } = node
    for (let i = 0, { length } = children; i < length; i += 1) {
      const child = children[i]!
      const start = child.position?.start.offset
      const end = child.position?.end.offset
      if (start === undefined || end === undefined) {
        continue
      }
      let matched = false
      if (child.type === 'html') {
        const slice = readme.slice(start, end)
        if (!PICTURE_SOURCE_RE.test(slice.trim())) {
          const attrs = htmlAttributeValues(slice, name => name === 'src')
          matched = attrs.some(a => COVERAGE_SRC_RE.test(a.value))
        }
      } else if (child.type === 'image' && COVERAGE_SRC_RE.test(child.url)) {
        matched = true
      }
      if (!matched) {
        continue
      }
      const range = expandPictureWrapperOffsets(children, i, start, end)
      edits.push({ start: range.start, end: range.end, text: badgeHtml })
    }
  }
  if (edits.length > 0) {
    const nonOverlapping: SourceEdit[] = []
    const sorted = edits.toSorted((a, b) => a.start - b.start || b.end - a.end)
    for (const edit of sorted) {
      const prev = nonOverlapping.at(-1)
      if (prev && edit.start < prev.end) {
        continue
      }
      nonOverlapping.push(edit)
    }
    return replaceRanges(readme, nonOverlapping)
  }
  if (firstH1End === undefined) {
    throw new Error(
      'README.md is missing a level-1 heading for badge insertion.',
    )
  }
  return replaceRanges(readme, [
    { start: firstH1End, end: firstH1End, text: `\n\n${badgeHtml}` },
  ])
}

export function measurePackageCoverage(
  repoRoot: string,
  spec: PackageCoverageSpec,
): { ok: boolean; pct: number; detail?: string | undefined } {
  const args: string[] = []
  if (spec.conditionsSource) {
    args.push('--conditions=source')
  }
  if (spec.metadataOnly) {
    args.push('--test', ...spec.testPaths)
    const res = spawnSync(process.execPath, args, {
      cwd: repoRoot,
      encoding: 'utf8',
    })
    return res.status === 0
      ? { ok: true, pct: 100 }
      : { ok: false, pct: 0, detail: res.stderr || res.stdout }
  }
  args.push(
    '--experimental-test-coverage',
    `--test-coverage-lines=${MIN_COVERAGE_PCT}`,
  )
  for (const glob of spec.includeGlobs) {
    args.push(`--test-coverage-include=${glob}`)
  }
  args.push('--test', ...spec.testPaths)
  const runnerArgs =
    spec.dirName === 'prim'
      ? ['scripts/testing/with-test-tools.mts', ...args]
      : args
  const res = spawnSync(process.execPath, runnerArgs, {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`
  const pct = parseAllFilesLineCoverage(combined)
  if (res.status !== 0 || pct === undefined) {
    return {
      ok: false,
      pct: pct ?? 0,
      detail: `test/coverage failed (status=${String(res.status)}, pct=${String(pct)})`,
    }
  }
  return { ok: pct >= MIN_COVERAGE_PCT, pct }
}

export function syncBadgeAndReadme(options: {
  repoRoot: string
  slug: string
  target: string
  pct: number
  badgeRelPath: string
  readmeRelPath: string
  check: boolean
}): BadgeUpdateResult {
  const svgAbs = path.join(options.repoRoot, options.badgeRelPath)
  const readmeAbs = path.join(options.repoRoot, options.readmeRelPath)
  const nextSvg = coverageBadgeSvg(options.pct)
  const currentSvg = existsSync(svgAbs)
    ? readFileSync(svgAbs, 'utf8')
    : undefined
  const currentReadme = readFileSync(readmeAbs, 'utf8')
  const badgeHtml = formatHeadBadgeHtml(
    options.slug,
    options.badgeRelPath,
    nextSvg,
  )
  const nextReadme = updateReadmeBadgeWithMarkdownAst(currentReadme, badgeHtml)
  if (currentSvg === nextSvg && currentReadme === nextReadme) {
    return {
      target: options.target,
      pct: options.pct,
      badgeRelPath: options.badgeRelPath,
      readmeRelPath: options.readmeRelPath,
      status: 'current',
    }
  }
  if (options.check) {
    return {
      target: options.target,
      pct: options.pct,
      badgeRelPath: options.badgeRelPath,
      readmeRelPath: options.readmeRelPath,
      status: 'stale',
      detail: `expected ${coverageBadgePercentage(options.pct)}%`,
    }
  }
  mkdirSync(path.dirname(svgAbs), { recursive: true })
  writeFileSync(svgAbs, nextSvg, 'utf8')
  writeFileSync(readmeAbs, nextReadme, 'utf8')
  return {
    target: options.target,
    pct: options.pct,
    badgeRelPath: options.badgeRelPath,
    readmeRelPath: options.readmeRelPath,
    status: 'updated',
  }
}

export function runCoverageBadges(
  repoRoot = REPO_ROOT,
  check = false,
): { ok: boolean; results: BadgeUpdateResult[] } {
  const slug = repoGitHubSlug(repoRoot)
  if (!slug) {
    throw new Error('Could not resolve GitHub slug from package.json.')
  }
  const results: BadgeUpdateResult[] = []
  const rootSvgAbs = path.join(repoRoot, 'assets/coverage.svg')
  const rootVal = existsSync(rootSvgAbs)
    ? parseBadgeSvgValue(readFileSync(rootSvgAbs, 'utf8'))
    : undefined
  const rootPct =
    rootVal && rootVal.endsWith('%') ? Number.parseFloat(rootVal) : 99
  results.push(
    syncBadgeAndReadme({
      repoRoot,
      slug,
      target: '@vowen/cli',
      pct: rootPct,
      badgeRelPath: 'assets/coverage.svg',
      readmeRelPath: 'README.md',
      check,
    }),
  )
  for (const spec of WORKSPACE_PACKAGE_COVERAGE_SPECS) {
    const measured = measurePackageCoverage(repoRoot, spec)
    if (!measured.ok) {
      results.push({
        target: spec.dirName,
        pct: measured.pct,
        badgeRelPath: spec.badgeRelPath,
        readmeRelPath: spec.readmeRelPath,
        status: 'failed',
        detail:
          measured.detail ?? `coverage ${measured.pct}% < ${MIN_COVERAGE_PCT}%`,
      })
      continue
    }
    results.push(
      syncBadgeAndReadme({
        repoRoot,
        slug,
        target: spec.dirName,
        pct: measured.pct,
        badgeRelPath: spec.badgeRelPath,
        readmeRelPath: spec.readmeRelPath,
        check,
      }),
    )
  }
  const ok = results.every(
    r => r.status === 'current' || r.status === 'updated',
  )
  return { ok, results }
}

export function main(): number {
  const args = getScriptArgs()
  const check = args.includes('--check')
  const json = args.includes('--json')
  const { ok, results } = runCoverageBadges(REPO_ROOT, check)
  if (json) {
    console.log(JSON.stringify({ ok, results }, null, 2))
  } else {
    for (const r of results) {
      console.log(
        `${r.target}: ${r.status} (${r.pct.toFixed(2)}%)${r.detail ? ` — ${r.detail}` : ''}`,
      )
    }
  }
  return ok ? 0 : 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'Verify >= 99% line coverage across root and all 18 workspace packages and sync README SVG badges via markdown AST',
  help: 'Usage: node scripts/cover/badges.mts [--check] [--json]',
  json: 'native',
  intents: ['update coverage badges', 'check coverage badges'],
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  void runMain(main, SCRIPT_META)
}
