import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkAgentsIndex,
  extractAgentDocLinks,
  runCheckAgentsIndexCli,
} from '../../../../packages/check/code-is-law/check-agents-index.mts'

test('extractAgentDocLinks deduplicates and strips anchor fragments', () => {
  const md = [
    '- [One](agents/one.md)',
    '- [One again](agents/one.md#section)',
    '- [Two](agents/sub/two.md)',
    '- [Other](docs/other.md)',
  ].join('\n')
  assert.deepEqual(extractAgentDocLinks(md), [
    'agents/one.md',
    'agents/sub/two.md',
  ])
})

test('checkAgentsIndex validates thin index, broken links, and orphan docs', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-agents-index-'))
  try {
    assert.equal(checkAgentsIndex(root).present, false)

    mkdirSync(path.join(root, 'agents'), { recursive: true })
    writeFileSync(path.join(root, 'agents/rules.md'), '# Rules\n')
    writeFileSync(
      path.join(root, 'AGENTS.md'),
      '# Agent instructions\n\n- [Rules](agents/rules.md)\n',
    )
    const ok = checkAgentsIndex(root)
    assert.equal(ok.ok, true)
    assert.deepEqual(ok.indexedDocs, ['agents/rules.md'])
    assert.equal(runCheckAgentsIndexCli([], root), 0)
    assert.equal(runCheckAgentsIndexCli(['--json'], root), 0)

    // Add orphan doc + broken link + exceed line limit
    writeFileSync(path.join(root, 'agents/orphan.md'), '# Orphan\n')
    writeFileSync(
      path.join(root, 'AGENTS.md'),
      [
        '# Agent instructions',
        '- [Rules](agents/rules.md)',
        '- [Missing](agents/missing.md)',
        'extra line 1',
        'extra line 2',
      ].join('\n'),
    )
    const bad = checkAgentsIndex(root, { maxLines: 3 })
    assert.equal(bad.ok, false)
    assert.deepEqual(
      bad.violations.map(v => v.rule),
      ['agents-index-too-long', 'broken-agent-doc-link', 'orphan-agent-doc'],
    )
    assert.equal(runCheckAgentsIndexCli(['--max-lines', '3'], root), 1)

    // Duplicate link + exceeds 40 KB byte cap
    writeFileSync(
      path.join(root, 'AGENTS.md'),
      `- [Rules](agents/rules.md)\n- [Rules 2](agents/rules.md)\n${'a'.repeat(42_000)}\n`,
    )
    const dupAndLarge = checkAgentsIndex(root)
    assert.ok(
      dupAndLarge.violations.some(
        v => v.rule === 'agents-index-exceeds-byte-cap',
      ),
    )
    assert.ok(
      dupAndLarge.violations.some(v => v.rule === 'duplicate-agent-doc-link'),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('check-agents-index CLI executes via --describe', () => {
  const res = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-agents-index.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0)
  assert.match(res.stdout, /AGENTS\.md/)
})
