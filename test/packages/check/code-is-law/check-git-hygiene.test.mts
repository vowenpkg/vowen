import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkGitHygiene,
  checkGitmodulesText,
  parseGitmodules,
  runCheckGitHygieneCli,
} from '../../../../packages/check/code-is-law/check-git-hygiene.mts'

test('parseGitmodules and checkGitmodulesText enforce upstream/<name>, branch, and shallow=true', () => {
  const clean = [
    '[submodule broken-header]',
    '[submodule "demo"]',
    '\tpath = upstream/demo',
    '\turl = https://github.com/example/demo.git',
    '\tbranch = v1.0.0',
    '\tshallow = true',
  ].join('\n')
  assert.equal(parseGitmodules(clean).length, 1)
  assert.deepEqual(checkGitmodulesText(clean), {
    checkedSubmodules: 1,
    violations: [],
  })

  const bad = [
    '[submodule "nested"]',
    '\tpath = vendor/nested/deep',
    '\turl = https://github.com/example/nested.git',
    '[submodule "unshallow"]',
    '\tpath = upstream/unshallow',
    '\tbranch = main',
    '\tshallow = false',
    '[submodule "nopath"]',
    '\tbranch = main',
    '\tshallow = true',
  ].join('\n')
  const res = checkGitmodulesText(bad)
  assert.equal(res.checkedSubmodules, 3)
  assert.deepEqual(
    res.violations.map(v => v.rule),
    [
      'submodule-outside-upstream',
      'submodule-missing-branch',
      'submodule-missing-shallow',
      'submodule-missing-shallow',
      'submodule-outside-upstream',
    ],
  )
})

test('checkGitHygiene catches nested .gitignore, bad .gitmodules, and tracked upstream gitlinks', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-git-hygiene-'))
  try {
    writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n')
    mkdirSync(path.join(root, 'template/base'), { recursive: true })
    writeFileSync(path.join(root, 'template/base/.gitignore'), 'dist/\n')
    writeFileSync(
      path.join(root, '.gitmodules'),
      '[submodule "ok"]\n\tpath = upstream/ok\n\tbranch = v1\n\tshallow = true\n',
    )

    const ok = checkGitHygiene(root)
    assert.equal(ok.ok, true)
    assert.equal(ok.checkedSubmodules, 1)
    assert.equal(runCheckGitHygieneCli([], root), 0)
    assert.equal(runCheckGitHygieneCli(['--json'], root), 0)

    mkdirSync(path.join(root, 'packages/app'), { recursive: true })
    mkdirSync(path.join(root, 'upstream'), { recursive: true })
    mkdirSync(path.join(root, '.git'), { recursive: true })
    writeFileSync(path.join(root, 'packages/app/.gitignore'), 'dist/\n')
    // Fake .git dir with upstream/ exercises git ls-files non-zero fallback
    assert.equal(checkGitHygiene(root).ok, false)

    // Real git repo with a staged nested .gitignore and 160000 gitlink under upstream/
    rmSync(path.join(root, '.git'), { recursive: true, force: true })
    spawnSync('git', ['init', '-q'], { cwd: root })
    spawnSync('git', ['add', 'packages/app/.gitignore'], { cwd: root })
    spawnSync(
      'git',
      [
        'update-index',
        '--add',
        '--cacheinfo',
        `160000,${'1'.repeat(40)},upstream/ok`,
      ],
      { cwd: root },
    )
    const bad = checkGitHygiene(root)
    assert.equal(bad.ok, false)
    assert.deepEqual(
      bad.violations.map(v => v.rule),
      ['nested-gitignore', 'tracked-upstream-gitlink'],
    )
    assert.equal(runCheckGitHygieneCli([], root), 1)
    assert.equal(
      checkGitHygiene(root, {
        files: ['packages/a/.gitignore'],
        gitlinks: ['upstream/a'],
      }).ok,
      false,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('check-git-hygiene CLI passes on live Vowen repo and answers --describe', () => {
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-git-hygiene.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.match(desc.stdout, /\.gitignore/)

  const live = checkGitHygiene()
  assert.equal(live.ok, true)
  assert.ok(live.checkedSubmodules > 0)
})
