import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkCodeownersText,
  checkDependabotText,
  checkGithubGovernance,
  runCheckGithubGovernanceCli,
} from '../../../../packages/check/code-is-law/check-github-governance.mts'

test('checkCodeownersText validates owners and conflict markers', () => {
  const clean = ['# owners', '* @org/core security@example.com'].join('\n')
  assert.deepEqual(checkCodeownersText('.github/CODEOWNERS', clean), [])

  const bad = ['<<<<<<< HEAD', '/src/', '/docs/ not-an-owner'].join('\n')
  assert.deepEqual(
    checkCodeownersText('.github/CODEOWNERS', bad).map(v => v.rule),
    [
      'codeowners-conflict-marker',
      'codeowners-missing-owner',
      'codeowners-missing-owner',
    ],
  )
})

test('checkDependabotText validates version, updates, and schedule/cooldown', () => {
  const clean = [
    'version: 2',
    'updates:',
    '  - package-ecosystem: npm',
    '    schedule:',
    '      interval: weekly',
  ].join('\n')
  assert.deepEqual(checkDependabotText('.github/dependabot.yml', clean), [])

  assert.deepEqual(
    checkDependabotText('.github/dependabot.yml', 'version: 1\n').map(
      v => v.rule,
    ),
    [
      'dependabot-invalid-version',
      'dependabot-missing-updates',
      'dependabot-missing-schedule',
    ],
  )
})

test('checkGithubGovernance runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-ghgov-'))
  try {
    assert.equal(runCheckGithubGovernanceCli([], root), 0)

    mkdirSync(path.join(root, '.github'), { recursive: true })
    writeFileSync(path.join(root, '.github/CODEOWNERS'), '* @org/maintainers\n')
    writeFileSync(
      path.join(root, '.github/dependabot.yml'),
      'version: 2\nupdates:\n  - package-ecosystem: npm\n    cooldown:\n      default-days: 7\n',
    )
    assert.equal(checkGithubGovernance(root).checkedFiles, 2)
    assert.equal(runCheckGithubGovernanceCli([], root), 0)
    assert.equal(runCheckGithubGovernanceCli(['--json'], root), 0)

    writeFileSync(path.join(root, '.github/CODEOWNERS'), '/src/\n')
    assert.equal(runCheckGithubGovernanceCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-github-governance.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkGithubGovernance().ok, true)
})
