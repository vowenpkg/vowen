import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  collectCodifiedKeywords,
  mineLawCandidates,
  mineProseLawsFromText,
  runMineLawsCli,
} from '../../../../packages/check/code-is-law/mine-laws.mts'

test('mineLawCandidates extracts prose rules, lint suppressions, and git signals, deduplicating and ranking', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-mine-laws-'))
  try {
    assert.equal(collectCodifiedKeywords(root).size, 0)

    mkdirSync(path.join(root, 'packages/check/code-is-law'), { recursive: true })
    mkdirSync(path.join(root, 'agents'), { recursive: true })
    mkdirSync(path.join(root, 'scripts'), { recursive: true })
    writeFileSync(
      path.join(root, 'packages/check/code-is-law/check-workflows.mts'),
      'export {}\n',
    )
    writeFileSync(
      path.join(root, 'packages/check/code-is-law/runtime.mts'),
      'export {}\n',
    )
    writeFileSync(
      path.join(root, 'AGENTS.md'),
      [
        '# Heading MUST ignore',
        '```sh',
        'echo NEVER inside fence',
        '```',
        '- NEVER commit secrets in workflows.',
        '- MUST validate custom binary framing headers.',
        '- MUST validate custom binary framing headers.',
      ].join('\n'),
    )
    writeFileSync(
      path.join(root, 'agents/rules.md'),
      'ALWAYS use explicit state machines.\n',
    )
    writeFileSync(
      path.join(root, 'scripts/a.mts'),
      [
        '// oxlint-disable-next-line vowen/no-default-export',
        '// oxlint-disable-next-line vowen/no-default-export',
        '// oxlint-disable-next-line vowen/no-default-export',
        '// eslint-disable-next-line no-console',
        'export const x = 1',
      ].join('\n'),
    )

    // Non-git repo skips git gracefully
    const nonGit = mineLawCandidates(root, {
      includeSuppressions: true,
      includeGit: true,
    })
    assert.ok(nonGit.totalCandidates >= 4)
    assert.ok(nonGit.uncodifiedCount >= 2)
    assert.equal(
      mineLawCandidates(root, { uncodifiedOnly: true }).candidates.every(
        c => !c.alreadyCodified,
      ),
      true,
    )

    // Git history mining
    spawnSync('git', ['init', '-q'], { cwd: root })
    spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root })
    spawnSync('git', ['config', 'user.name', 'Test'], { cwd: root })
    spawnSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: root })
    spawnSync('git', ['add', '.'], { cwd: root })
    spawnSync('git', ['commit', '-q', '--no-verify', '-m', 'chore: normal commit'], {
      cwd: root,
    })
    writeFileSync(path.join(root, 'agents/b.md'), 'note\n')
    spawnSync('git', ['add', '.'], { cwd: root })
    spawnSync(
      'git',
      ['commit', '-q', '--no-verify', '-m', 'revert: prevent flaky workflows regression'],
      { cwd: root },
    )
    writeFileSync(path.join(root, 'agents/c.md'), 'note2\n')
    spawnSync('git', ['add', '.'], { cwd: root })
    spawnSync(
      'git',
      ['commit', '-q', '--no-verify', '-m', 'fix: never drop custom framing bytes'],
      { cwd: root },
    )

    const withGit = mineLawCandidates(root, {
      paths: ['AGENTS.md', 'agents', 'missing-dir'],
      includeSuppressions: true,
      includeGit: true,
    })
    assert.ok(withGit.candidates.some(c => c.source === 'git-history'))
    assert.ok(withGit.candidates.some(c => c.source === 'suppression'))
    assert.ok(
      mineProseLawsFromText('x.md', 'DO NOT skip tests.\n', new Map()).length ===
        1,
    )

    assert.equal(
      runMineLawsCli(
        ['--paths', 'AGENTS.md,agents', '--suppressions', '--git', '--top', '5'],
        root,
      ),
      0,
    )
    assert.equal(
      runMineLawsCli(['--uncodified-only', '--top', 'bad', '--json'], root),
      0,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  // Run against live Vowen repo
  const live = mineLawCandidates()
  assert.ok(live.scannedFiles >= 1)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/mine-laws.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
