import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { REPO_ROOT } from '../../../.vowen/scripts/paths.mts'
import { checkPackageReadmeText } from '../../../packages/check/codify/check-package-readmes.mts'
import {
  analyzeReadmeEntry,
  buildProposedPithyReadme,
  collectReadmeEntries,
  renderReadmeReviewHtml,
} from '../../../scripts/reports/readme/review.mts'

test('buildProposedPithyReadme builds minimal 0.1.0 README', () => {
  const md = buildProposedPithyReadme({
    pkgName: '@vowen/demo',
    description: 'Demo package.',
    badgeLine: '<picture><img src="assets/badges/demo.svg" /></picture>',
  })
  assert.match(md, /^# @vowen\/demo/u)
  assert.match(md, /## Install/)
  assert.match(md, /pnpm add @vowen\/demo/)
  assert.match(md, /## Usage/)
  assert.match(md, /## License/)
})

test('renderReadmeReviewHtml renders GitHub preview by default with source toggles', () => {
  const entry = analyzeReadmeEntry({
    id: 'pkg-demo',
    pkgName: '@vowen/demo',
    relPath: 'packages/demo/README.md',
    version: '0.1.0',
    description: 'Demo package.',
    content:
      '# @vowen/demo\n\nDemo package.\n\n## Install\n\n```sh\npnpm add @vowen/demo\n```\n',
  })

  const html = renderReadmeReviewHtml([entry], '2026-12-14T00:00:00.000Z')
  assert.match(html, /data-view-global="preview" aria-pressed="true"/)
  assert.match(html, /data-view-global="source" aria-pressed="false"/)
  assert.match(html, /data-view="preview" aria-pressed="true"/)
  assert.match(html, /data-view="source" aria-pressed="false"/)
  assert.match(
    html,
    /<div class="md-preview markdown-body"><h1>@vowen\/demo<\/h1>/,
  )
  assert.match(html, /<pre class="md-source hidden"># @vowen\/demo/)
})

test('collectReadmeEntries reads root and workspace package READMEs', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-readme-review-'))
  try {
    mkdirSync(path.join(tmp, 'packages', 'alpha'), { recursive: true })
    writeFileSync(
      path.join(tmp, 'package.json'),
      JSON.stringify({
        name: '@vowen/cli',
        version: '0.1.0',
        description: 'CLI',
      }),
    )
    writeFileSync(path.join(tmp, 'README.md'), '# @vowen/cli\n\nCLI.\n')
    writeFileSync(
      path.join(tmp, 'packages', 'alpha', 'package.json'),
      JSON.stringify({
        name: '@vowen/alpha',
        version: '0.1.0',
        description: 'Alpha',
      }),
    )
    writeFileSync(
      path.join(tmp, 'packages', 'alpha', 'README.md'),
      '# @vowen/alpha\n\nAlpha.\n',
    )

    const entries = collectReadmeEntries({ repoRoot: tmp })
    assert.equal(entries.length, 2)
    assert.equal(entries[0]?.pkgName, '@vowen/cli')
    assert.equal(entries[1]?.pkgName, '@vowen/alpha')
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('all 19 live repo proposedPithy READMEs and all 18 workspace READMEs pass codified package README laws', () => {
  const entries = collectReadmeEntries({ repoRoot: REPO_ROOT })
  assert.equal(entries.length, 19)
  for (const entry of entries) {
    assert.deepEqual(
      entry.proposedViolations,
      [],
      `Expected 0 violations for ${entry.pkgName} proposal, got: ${JSON.stringify(entry.proposedViolations)}`,
    )
    assert.doesNotMatch(
      entry.proposedPithy,
      /^Use @vowen\/.+ in your repo\.$/mu,
      `Expected bespoke 1-sentence summary for ${entry.pkgName}`,
    )
    assert.deepEqual(
      checkPackageReadmeText({
        pkg: { name: entry.pkgName },
        relPath: entry.relPath,
        markdown: entry.proposedPithy,
      }).filter(v => v.rule !== 'readme-missing-archetype-section'),
      [],
    )
    if (entry.relPath.startsWith('packages/')) {
      assert.deepEqual(
        entry.violations,
        [],
        `Expected 0 live violations for ${entry.relPath}, got: ${JSON.stringify(entry.violations)}`,
      )
    }
  }
})
