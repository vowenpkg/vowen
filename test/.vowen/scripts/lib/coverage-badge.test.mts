import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  BADGE_ASSET_PATH,
  BADGE_HEIGHT,
  BADGE_MARKDOWN,
  BADGE_PLACEHOLDER,
  badgeAssetPath,
  badgeColor,
  badgeImgTag,
  coverageBadgePercentage,
  coverageBadgeRef,
  coverageBadgeSvg,
  coverageBadgeUrl,
  coverageScriptName,
  hasUnrecognizedCoverageBadge,
  migrateReadmeBadge,
  parseBadgeSvgValue,
  readmeBadgeForm,
  readCoveragePct,
  renderBadge,
  renderCoverageBadge,
  svgWidth,
  wrapCoverageBadgeReference,
} from '../../../../.vowen/scripts/lib/coverage-badge.mts'
import { percentBadgeColor } from '../../../../.vowen/scripts/lib/percent-badge.mts'
import {
  COVERAGE_SUMMARY_PATH,
  REPO_ROOT,
} from '../../../../.vowen/scripts/paths.mts'

describe('coverage-badge', () => {
  it('exposes canonical constants and badgeColor alias', () => {
    assert.equal(BADGE_ASSET_PATH, 'assets/coverage.svg')
    assert.equal(BADGE_HEIGHT, 20)
    assert.equal(BADGE_MARKDOWN, '![Coverage](assets/coverage.svg)')
    assert.equal(BADGE_PLACEHOLDER, 'n/a')
    assert.equal(badgeColor, percentBadgeColor)
  })

  it('extracts svgWidth and formats badgeImgTag and coverageBadgeUrl', () => {
    assert.equal(
      svgWidth(
        '<svg xmlns="http://www.w3.org/2000/svg" width="98" height="20">',
      ),
      '98',
    )
    assert.equal(svgWidth('<svg width="98.5" height="20">'), '98.5')
    assert.equal(svgWidth('<svg height="20">'), undefined)
    assert.equal(svgWidth('not svg'), undefined)

    assert.equal(
      badgeImgTag('assets/coverage.svg', 'Coverage'),
      '<img src="assets/coverage.svg" height="20" alt="Coverage" />',
    )
    assert.equal(
      coverageBadgeUrl('acme/widget'),
      'https://raw.githubusercontent.com/acme/widget/HEAD/assets/coverage.svg',
    )
  })

  it('builds coverageBadgeRef with relative or absolute src and deterministic 12-char revision', () => {
    const svgA = coverageBadgeSvg(88)
    const svgB = coverageBadgeSvg(95)

    const relRef = coverageBadgeRef(undefined, svgA)
    assert.match(
      relRef,
      /^<picture><img src="assets\/coverage\.svg\?v=[0-9a-f]{12}" height="20" alt="Coverage" \/><\/picture>$/,
    )

    const absRefA = coverageBadgeRef('acme/widget', svgA)
    const absRefB = coverageBadgeRef('acme/widget', svgB)
    assert.match(
      absRefA,
      /^<picture><img src="https:\/\/raw\.githubusercontent\.com\/acme\/widget\/HEAD\/assets\/coverage\.svg\?v=[0-9a-f]{12}" height="20" alt="Coverage" \/><\/picture>$/,
    )
    assert.notEqual(absRefA, absRefB)
    assert.equal(coverageBadgeRef('acme/widget', svgA), absRefA)
  })

  it('classifies README badge forms and detects unrecognized coverage badges', () => {
    assert.equal(
      readmeBadgeForm(
        '<img src="https://raw.githubusercontent.com/acme/widget/HEAD/assets/coverage.svg?v=abc" height="20" alt="Coverage" />',
      ),
      'img',
    )
    assert.equal(
      readmeBadgeForm(
        '<img src="assets/coverage-score.svg" height="20" alt="Coverage" />',
      ),
      'relative-img',
    )
    assert.equal(
      readmeBadgeForm('![Coverage](assets/coverage.svg)'),
      'markdown',
    )
    assert.equal(
      readmeBadgeForm(
        '![coverage score](https://raw.githubusercontent.com/acme/widget/HEAD/assets/repo/badges/coverage-score.svg?v=1)',
      ),
      'markdown',
    )
    assert.equal(
      readmeBadgeForm('<img src="assets/repo/coverage.svg" height="20" />'),
      'legacy-asset',
    )
    assert.equal(
      readmeBadgeForm(
        '<img src="https://raw.githubusercontent.com/acme/widget/HEAD/assets/repo/badges/coverage-score.svg" />',
      ),
      'legacy-asset',
    )
    assert.equal(
      readmeBadgeForm(
        '![Coverage](https://img.shields.io/badge/coverage-99.10%25-brightgreen)',
      ),
      'shields',
    )
    assert.equal(
      readmeBadgeForm(
        '<img alt="Coverage" src="https://img.shields.io/badge/coverage-<PCT>%25-grey" height="20">',
      ),
      'shields',
    )
    assert.equal(readmeBadgeForm('# Widget\nNo badge here.'), undefined)

    assert.equal(
      hasUnrecognizedCoverageBadge(
        '![Coverage](https://example.com/custom-coverage.svg)',
      ),
      true,
    )
    assert.equal(
      hasUnrecognizedCoverageBadge(
        '<img alt="Coverage status" src="https://example.com/badge.svg" />',
      ),
      true,
    )
    assert.equal(
      hasUnrecognizedCoverageBadge('![Coverage](assets/coverage.svg)'),
      false,
    )
    assert.equal(hasUnrecognizedCoverageBadge('# Clean README'), false)
  })

  it('migrates and wraps README badge references across legacy and current spellings', () => {
    const svg = coverageBadgeSvg(94)
    const expectedRef = coverageBadgeRef('acme/widget', svg)

    const cases = [
      '![Coverage](https://img.shields.io/badge/coverage-97.5%25-green)',
      '<img alt="Coverage" src="https://img.shields.io/badge/coverage-99%25-brightgreen" height="20">',
      '<img src="assets/repo/badges/coverage.svg" height="20" />',
      '![Coverage](assets/coverage.svg)',
      '<img src="assets/coverage.svg" height="20" alt="Coverage" />',
      '<a href="https://example.com"><picture><img src="https://raw.githubusercontent.com/old/repo/HEAD/assets/coverage.svg?v=deadbeef" height="20" alt="Coverage" /></picture></a>',
      '[![Coverage](assets/coverage.svg)](https://example.com)',
    ]

    for (const badge of cases) {
      const readme = `# Title\n\n${badge}\n`
      assert.equal(
        migrateReadmeBadge(readme, 'acme/widget', svg),
        `# Title\n\n${expectedRef}\n`,
      )
    }

    assert.equal(
      migrateReadmeBadge('# No badge', 'acme/widget', svg),
      '# No badge',
    )

    assert.equal(
      wrapCoverageBadgeReference(
        '<a href="https://x"><img src="assets/coverage.svg" height="20" alt="Coverage" /></a>',
      ),
      '<picture><img src="assets/coverage.svg" height="20" alt="Coverage" /></picture>',
    )
    assert.equal(
      wrapCoverageBadgeReference('![Coverage](assets/coverage.svg)'),
      '<picture><img src="assets/coverage.svg" height="20" alt="Coverage" /></picture>',
    )
  })

  it('renders deterministic SVGs, computes percentages, and parses SVG labels', () => {
    const custom = renderBadge('Cov', 'A/10%', '#48bb78')
    assert.match(
      custom,
      /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="\d+" height="20" role="img" aria-label="Cov: A\/10%">/,
    )
    assert.match(custom, /<title>Cov: A\/10%<\/title>/)
    assert.match(custom, /fill="#48bb78"/)

    const direct = renderCoverageBadge('87%', '#48bb78')
    assert.equal(parseBadgeSvgValue(direct), '87%')

    assert.equal(coverageBadgePercentage(99.6), 99)
    assert.equal(coverageBadgePercentage(87.4), 87)
    assert.equal(coverageBadgePercentage(100), 100)

    const naSvg = coverageBadgeSvg(undefined)
    assert.match(naSvg, /fill="#9f9f9f"/)
    assert.equal(parseBadgeSvgValue(naSvg), 'n/a')

    const highSvg = coverageBadgeSvg(99.6)
    assert.match(highSvg, /fill="#48bb78"/)
    assert.equal(parseBadgeSvgValue(highSvg), '99%')

    const midSvg = coverageBadgeSvg(65)
    assert.match(midSvg, /fill="#ed8936"/)
    assert.equal(parseBadgeSvgValue(midSvg), '65%')

    const lowSvg = coverageBadgeSvg(40)
    assert.match(lowSvg, /fill="#f56565"/)
    assert.equal(parseBadgeSvgValue(lowSvg), '40%')

    assert.equal(
      parseBadgeSvgValue('<svg aria-label="coverage: 95%"></svg>'),
      '95%',
    )
    assert.equal(parseBadgeSvgValue('<svg></svg>'), undefined)
    assert.equal(
      badgeAssetPath('/tmp/example'),
      path.join('/tmp/example', BADGE_ASSET_PATH),
    )
  })

  it('reads coverage percentage from sourceSummary and cacheSummary with validation', t => {
    const cacheRel = path.relative(REPO_ROOT, COVERAGE_SUMMARY_PATH)

    const emptyRoot = mkdtempSync(path.join(os.tmpdir(), 'cov-empty-'))
    t.after(() => rmSync(emptyRoot, { recursive: true, force: true }))
    assert.equal(readCoveragePct(emptyRoot), undefined)

    const cacheRoot = mkdtempSync(path.join(os.tmpdir(), 'cov-cache-'))
    t.after(() => rmSync(cacheRoot, { recursive: true, force: true }))
    const cachePath = path.join(cacheRoot, cacheRel)
    mkdirSync(path.dirname(cachePath), { recursive: true })

    writeFileSync(cachePath, '{broken json', 'utf8')
    assert.equal(readCoveragePct(cacheRoot), undefined)

    writeFileSync(cachePath, 'null', 'utf8')
    assert.equal(readCoveragePct(cacheRoot), undefined)

    writeFileSync(cachePath, JSON.stringify({ total: null }), 'utf8')
    assert.equal(readCoveragePct(cacheRoot), undefined)

    writeFileSync(cachePath, JSON.stringify({ total: { lines: null } }), 'utf8')
    assert.equal(readCoveragePct(cacheRoot), undefined)

    writeFileSync(
      cachePath,
      JSON.stringify({ total: { lines: { pct: 'bad' } } }),
      'utf8',
    )
    assert.equal(readCoveragePct(cacheRoot), undefined)

    writeFileSync(
      cachePath,
      JSON.stringify({ total: { lines: { pct: 84.25 } } }),
      'utf8',
    )
    assert.equal(readCoveragePct(cacheRoot), 84.25)

    // Invalid cumulativeCoverage counts fall back to cumulativeCoverage.pct.
    writeFileSync(
      cachePath,
      JSON.stringify({
        total: {
          cumulativeCoverage: { covered: 110, pct: 77.5, total: 100 },
        },
      }),
      'utf8',
    )
    assert.equal(readCoveragePct(cacheRoot), 77.5)

    // Valid cumulativeCoverage counts compute exact percentage.
    writeFileSync(
      cachePath,
      JSON.stringify({
        total: {
          cumulativeCoverage: { covered: 45, pct: 10, total: 50 },
        },
      }),
      'utf8',
    )
    assert.equal(readCoveragePct(cacheRoot), 90)

    // sourceSummary takes precedence over cacheSummary when both exist.
    const sourcePath = path.join(
      cacheRoot,
      'docs/audit/combined-src-execution-coverage/coverage-summary.json',
    )
    mkdirSync(path.dirname(sourcePath), { recursive: true })
    writeFileSync(
      sourcePath,
      JSON.stringify({
        total: {
          cumulativeCoverage: { covered: 99, total: 100 },
        },
      }),
      'utf8',
    )
    assert.equal(readCoveragePct(cacheRoot), 99)
  })

  it('resolves coverageScriptName in preference order and handles invalid manifests', t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'cov-pkg-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const pkgPath = path.join(root, 'package.json')

    assert.equal(coverageScriptName(root), undefined)

    writeFileSync(pkgPath, '{bad', 'utf8')
    assert.equal(coverageScriptName(root), undefined)

    writeFileSync(pkgPath, 'null', 'utf8')
    assert.equal(coverageScriptName(root), undefined)

    writeFileSync(pkgPath, JSON.stringify({ name: 'pkg' }), 'utf8')
    assert.equal(coverageScriptName(root), undefined)

    writeFileSync(
      pkgPath,
      JSON.stringify({ scripts: { test: 'node --test' } }),
      'utf8',
    )
    assert.equal(coverageScriptName(root), undefined)

    writeFileSync(
      pkgPath,
      JSON.stringify({ scripts: { 'test:cover': 'node --test' } }),
      'utf8',
    )
    assert.equal(coverageScriptName(root), 'test:cover')

    writeFileSync(
      pkgPath,
      JSON.stringify({
        scripts: { coverage: 'node --test', 'test:cover': 'node --test' },
      }),
      'utf8',
    )
    assert.equal(coverageScriptName(root), 'coverage')

    writeFileSync(
      pkgPath,
      JSON.stringify({
        scripts: {
          cover: 'node --test',
          coverage: 'node --test',
          'test:cover': 'node --test',
        },
      }),
      'utf8',
    )
    assert.equal(coverageScriptName(root), 'cover')
  })
})
