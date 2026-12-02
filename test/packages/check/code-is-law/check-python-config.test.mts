import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkPythonConfig,
  checkPythonConfigText,
  runCheckPythonConfigCli,
} from '../../../../packages/check/code-is-law/check-python-config.mts'

test('checkPythonConfigText catches plaintext indexes, embedded creds, and unpinned deps', () => {
  const clean = [
    '# pinned dependencies',
    '--index-url https://pypi.org/simple',
    '--extra-index-url http://localhost:8080/simple',
    'requests==2.32.3',
    'pkg @ git+https://github.com/org/repo.git@abcdef1234567890',
  ].join('\n')
  assert.deepEqual(checkPythonConfigText('requirements.txt', clean), [])

  const bad = [
    '--index-url http://pypi.internal.example/simple',
    'url = "https://user:secret@pypi.internal.example/simple"',
    'requests==*',
    'git+http://example.com/repo.git',
    'git+https://github.com/org/repo.git@main',
  ].join('\n')
  assert.deepEqual(
    checkPythonConfigText('requirements.txt', bad).map(v => v.rule),
    [
      'python-plaintext-index-url',
      'python-embedded-index-creds',
      'python-unpinned-dep',
      'python-unpinned-dep',
      'python-unpinned-dep',
    ],
  )
})

test('checkPythonConfig handles fixtures, explicit files, missing roots, and live repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-pycfg-'))
  try {
    assert.equal(checkPythonConfig(path.join(root, 'missing')).checkedFiles, 0)
    assert.equal(checkPythonConfig(root, ['missing.txt']).checkedFiles, 0)
    assert.equal(runCheckPythonConfigCli([], root), 0)

    writeFileSync(path.join(root, 'pyproject.toml'), '[project]\nname = "demo"\n')
    writeFileSync(path.join(root, 'requirements-dev.txt'), 'pytest==8.3.0\n')
    assert.equal(checkPythonConfig(root).checkedFiles, 2)
    assert.equal(runCheckPythonConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'requirements.txt'),
      '--index-url http://evil.example/simple\n',
    )
    assert.equal(runCheckPythonConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-python-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkPythonConfig().ok, true)
})
