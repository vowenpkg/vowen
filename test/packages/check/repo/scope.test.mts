import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  unlinkSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  parseScope,
  scopedFiles,
  toolCommands,
} from '../../../../packages/check/repo/scope.mts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'vowen-scope-'))
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' })
  git('init', '--quiet')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.invalid')
  for (const file of [
    'unchanged.mts',
    'modified.mts',
    'staged.cpp',
    'deleted.mts',
  ]) {
    writeFileSync(join(root, file), 'old')
  }
  git('add', '.')
  git('commit', '--quiet', '-m', 'fixture')
  return { root, git }
}

test('modified scope includes changed and new files, staged excludes unstaged files, all includes unchanged files', () => {
  const { root, git } = fixture()
  try {
    writeFileSync(join(root, 'modified.mts'), 'new')
    writeFileSync(join(root, 'staged.cpp'), 'new')
    git('add', 'staged.cpp')
    writeFileSync(join(root, 'space and\nnewline.mts'), 'new')
    unlinkSync(join(root, 'deleted.mts'))
    assert.deepEqual(scopedFiles(root, []), [
      'modified.mts',
      'space and\nnewline.mts',
      'staged.cpp',
    ])
    assert.deepEqual(scopedFiles(root, ['--staged']), ['staged.cpp'])
    assert.throws(
      () => scopedFiles(root, ['--staged', 'modified.mts']),
      /not staged/,
    )
    assert.ok(scopedFiles(root, ['--all']).includes('unchanged.mts'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('staged runs reject partially staged files instead of checking or fixing unstaged content', () => {
  const { root, git } = fixture()
  try {
    writeFileSync(join(root, 'staged.cpp'), 'staged')
    git('add', 'staged.cpp')
    writeFileSync(join(root, 'staged.cpp'), 'unstaged')
    assert.throws(() => scopedFiles(root, ['--staged']), /Partially staged/)
    assert.deepEqual(scopedFiles(root, ['--modified']), ['staged.cpp'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('scope excludes generated files, deleted files and symlinks, and rejects paths outside the repo', () => {
  const { root } = fixture()
  try {
    mkdirSync(join(root, '.vowen'))
    writeFileSync(
      join(root, '.vowen/snippets.lock.json'),
      JSON.stringify({ files: { 'unchanged.mts': {} } }),
    )
    symlinkSync(join(root, 'modified.mts'), join(root, 'link.mts'))
    assert.deepEqual(
      scopedFiles(root, ['unchanged.mts', 'link.mts', 'missing.mts']),
      [],
    )
    assert.throws(() => scopedFiles(root, ['../escape.mts']), /outside/)
    assert.throws(() => parseScope(['--watch']), /Unknown scope/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('one lint flow routes JavaScript and native files and keeps paths as literal arguments', () => {
  const tools = [
    {
      name: 'JS',
      extensions: ['.mts'],
      check: ['oxlint', '--', '{files}'],
      fix: ['oxlint', '--fix', '--', '{files}'],
    },
    {
      name: 'C++',
      extensions: ['.cpp'],
      check: ['clang-tidy', '{files}'],
      fix: ['clang-tidy', '--fix', '{files}'],
    },
  ]
  assert.deepEqual(
    toolCommands(['-name.mts', 'a b.cpp', 'readme.md'], tools, false),
    [
      ['oxlint', '--', './-name.mts'],
      ['clang-tidy', './a b.cpp'],
    ],
  )
  assert.deepEqual(toolCommands([], tools, true), [])
  assert.throws(
    () =>
      toolCommands(
        ['a.mts'],
        [{ ...tools[0]!, check: ['oxlint', '.'] }],
        false,
      ),
    /placeholder/,
  )
})
