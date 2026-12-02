import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkTimelessDocs,
  checkTimelessDocsText,
  cleanTimelessDocsText,
  fixTimelessDocs,
  runCheckTimelessDocsCli,
} from '../../../../packages/check/codify/check-timeless-docs.mts'
import { runSafeAutofixers } from '../../../../packages/check/codify/fixers.mts'
import {
  runScopedChecks,
  selectScopedChecks,
} from '../../../../packages/check/codify/scoped-runner.mts'

test('checkTimelessDocsText flags dated entries, stage labels, rollout vN tags, and shipped phrasing while allowing technical exceptions', () => {
  const clean = [
    '# Guide',
    '<!-- MODEL-PRICING-SNAPSHOT: 2026-10-26 -->',
    'Protocol revision 2026-07-28 is stateless.',
    'Model cost Tier 1: `claude-haiku-4-5` runs mechanical checks.',
    'Release `v1.2.3` runs on V8 with `api/v1` endpoints.',
    'Read [the changelog](https://example.com/2026-08-02-notes).',
    'Avoid "shipped" wording in docs.',
    'Exception line (2026-08-02) <!-- timeless-docs: allow -->',
    '````md',
    '```sh',
    'Phase 1 / Wave 2 / 2026-08-02 / shipped feature inside nested code fence',
    '```',
    '````',
  ].join('\n')
  assert.deepEqual(checkTimelessDocsText('docs/ok.md', clean), [])

  const bad = [
    'Date: 2026-10-18',
    '### Verified current state (2026-08-02)',
    'Updated in May 2026 after review.',
    'Step-by-step rollout (7 phases) starts with Phase 1.',
    'Completed across Wave 10A in a twelve-wave campaign.',
    'Follow the Tier 6 rollout for ARM64.',
    'The v2 rewrite replaces the old parser.',
    'Verify the shipped API before publishing.',
  ].join('\n')
  assert.deepEqual(
    checkTimelessDocsText('docs/bad.md', bad).map(v => v.rule),
    [
      'dated-doc-entry',
      'dated-doc-entry',
      'dated-doc-entry',
      'stage-phase-label',
      'stage-wave-label',
      'stage-tier-label',
      'rollout-version-label',
      'shipped-label',
    ],
  )
})

test('cleanTimelessDocsText and fixTimelessDocs strip mechanical stamps without touching code, URLs, or comments', () => {
  const input = [
    '# Notes',
    '',
    'Date: 2026-10-18',
    '',
    '### Verified current state (2026-08-02)',
    'Scope is empty (`@example/module`; verified 2026-08-08).',
    'Read `src/file.mts`. Read 2026-08-02.',
    'Verified on 2026-11-10: both packages match.',
    'As of 2026-05, see [changelog](https://example.com/2026-05-01).',
    'Step-by-step rollout (7 phases).',
    'Verify the shipped API and shipped declarations for shipped-code claims.',
    '<!-- MODEL-PRICING-SNAPSHOT: 2026-10-26 -->',
    '```sh',
    'echo "Date: 2026-10-18 shipped API"',
    '```',
    'Keep (2026-08-02) <!-- timeless-docs: allow -->',
    '',
  ].join('\n')

  const result = cleanTimelessDocsText(input)
  assert.equal(result.changed, true)
  assert.ok(result.fixesApplied >= 8)
  assert.deepEqual(checkTimelessDocsText('docs/notes.md', result.text), [])
  assert.ok(result.text.includes('https://example.com/2026-05-01'))
  assert.ok(result.text.includes('<!-- MODEL-PRICING-SNAPSHOT: 2026-10-26 -->'))
  assert.ok(result.text.includes('echo "Date: 2026-10-18 shipped API"'))
  assert.ok(
    result.text.includes('Keep (2026-08-02) <!-- timeless-docs: allow -->'),
  )
  assert.ok(result.text.includes('(7 steps)'))
  assert.ok(result.text.includes('published API'))
  assert.ok(result.text.includes('published declarations'))
  assert.ok(result.text.includes('production-code'))
})

test('CLI, scoped-runner, fixers, and live Vowen scan work end-to-end', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-timeless-docs-'))
  try {
    mkdirSync(path.join(root, 'docs/audit'), { recursive: true })
    writeFileSync(
      path.join(root, 'docs/clean.md'),
      '# Clean\n\nTimeless guide.\n',
    )
    writeFileSync(
      path.join(root, 'docs/CHANGELOG.md'),
      '# Changelog\n\n2026-08-02\n',
    )
    writeFileSync(path.join(root, 'docs/audit/report.md'), 'Date: 2026-08-02\n')
    writeFileSync(path.join(root, 'docs/notes.txt'), 'Date: 2026-08-02\n')
    assert.equal(checkTimelessDocs(root).ok, true)
    assert.equal(
      runCheckTimelessDocsCli(
        ['--paths', 'docs/clean.md,docs/audit/report.md'],
        root,
      ),
      0,
    )
    assert.equal(runCheckTimelessDocsCli([], root), 0)
    assert.equal(runCheckTimelessDocsCli(['--json'], root), 0)

    const badPath = path.join(root, 'docs/dated.md')
    writeFileSync(
      badPath,
      '# Log\n\nDate: 2026-10-18\n\nVerify the shipped API (2026-08-02).\n',
    )
    assert.equal(runCheckTimelessDocsCli([], root), 1)
    assert.equal(runCheckTimelessDocsCli(['--dry-run'], root), 0)
    assert.ok(readFileSync(badPath, 'utf8').includes('2026-10-18'))

    assert.equal(
      selectScopedChecks(['docs/dated.md']).some(c => c.id === 'timeless-docs'),
      true,
    )
    assert.equal(
      selectScopedChecks(['CHANGELOG.md']).some(c => c.id === 'timeless-docs'),
      false,
    )
    assert.equal(runScopedChecks(root, { files: ['docs/dated.md'] }).ok, false)

    assert.equal(runCheckTimelessDocsCli(['--fix', '--json'], root), 0)
    assert.equal(checkTimelessDocs(root).ok, true)
    assert.equal(runScopedChecks(root, { files: ['docs/dated.md'] }).ok, true)

    // Test runSafeAutofixers integration too.
    writeFileSync(badPath, '# Log\n\nVerify the shipped release.\n')
    const autofix = runSafeAutofixers(root)
    assert.ok(autofix.actions.some(a => a.fixer === 'clean-timeless-docs'))
    assert.equal(checkTimelessDocs(root).ok, true)

    // Manual finding remains non-zero after --fix.
    writeFileSync(badPath, '# Log\n\nPhase 3 needs manual rewrite.\n')
    assert.equal(runCheckTimelessDocsCli(['--fix'], root), 1)
    const remaining = fixTimelessDocs(root, { roots: ['docs/dated.md'] })
    assert.equal(remaining.remaining.length, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/codify/check-timeless-docs.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)

  const live = checkTimelessDocs()
  assert.equal(live.ok, true, JSON.stringify(live.violations))
  assert.ok(live.scannedFiles > 0)
})
