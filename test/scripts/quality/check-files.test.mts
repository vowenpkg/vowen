import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CHECK_FILES_STATES,
  discoverChangedFiles,
  main,
  runCheckFiles,
  scriptMeta,
} from '../../../scripts/quality/check-files.mts'

test('check-files scriptMeta declares describe, help, json, intents, and replaces', () => {
  assert.ok(scriptMeta.describe)
  assert.ok(scriptMeta.help)
  assert.equal(scriptMeta.json, 'native')
  assert.ok(scriptMeta.intents?.includes('format and lint changed files only'))
  assert.ok(scriptMeta.replaces?.includes('oxlint'))
  assert.ok(scriptMeta.replaces?.includes('oxfmt'))
})

test('discoverChangedFiles parses modified, untracked, renamed, and skips deleted files', () => {
  const files = discoverChangedFiles('/repo', () => ({
    status: 0,
    stdout: [
      ' M scripts/a.mts',
      '?? scripts/b.mts',
      'R  old.mts -> scripts/c.mts',
      ' D deleted.mts',
    ].join('\n'),
    stderr: '',
  }))
  assert.deepEqual(files, ['scripts/a.mts', 'scripts/b.mts', 'scripts/c.mts'])
})

test('runCheckFiles transitions cleanly through empty, passed, and failed states', () => {
  const empty = runCheckFiles(
    { rootDir: '/repo', files: ['README.bin'] },
    {
      fileExists: () => true,
      run: () => ({ status: 0, stdout: '', stderr: '' }),
    },
  )
  assert.equal(empty.ok, true)
  assert.equal(empty.state, CHECK_FILES_STATES.EMPTY)

  const calls: string[] = []
  const passed = runCheckFiles(
    { rootDir: '/repo', files: ['scripts/demo.mts', 'data/sample.json'] },
    {
      fileExists: () => true,
      run: (cmd, args) => {
        calls.push(`${cmd} ${args.join(' ')}`)
        return { status: 0, stdout: 'ok', stderr: '' }
      },
    },
  )
  assert.equal(passed.ok, true)
  assert.equal(passed.state, CHECK_FILES_STATES.PASSED)
  assert.equal(calls.length, 2)
  assert.match(calls[0]!, /oxfmt.*--check.*scripts\/demo\.mts/u)
  assert.match(calls[1]!, /oxlint.*--deny-warnings.*scripts\/demo\.mts/u)

  const fmtFailed = runCheckFiles(
    { rootDir: '/repo', files: ['scripts/demo.mts'] },
    {
      fileExists: () => true,
      run: () => ({ status: 1, stdout: 'format mismatch', stderr: '' }),
    },
  )
  assert.equal(fmtFailed.ok, false)
  assert.equal(fmtFailed.state, CHECK_FILES_STATES.FAILED)
  assert.equal(fmtFailed.formatStatus, 1)
})

test('main supports --fix (lint before format) and --json, and rejects missing explicit files', () => {
  const calls: string[] = []
  const code = main(['--fix', '--json', 'scripts/demo.mts'], '/repo', {
    fileExists: () => true,
    run: (cmd, args) => {
      calls.push(`${cmd} ${args.join(' ')}`)
      return { status: 0, stdout: '', stderr: '' }
    },
  })
  assert.equal(code, 0)
  assert.match(calls[0]!, /oxlint.*--fix/u)
  assert.match(calls[1]!, /oxfmt.*--write/u)

  const missing = runCheckFiles(
    { rootDir: '/repo', files: ['scripts/does-not-exist.mts'] },
    {
      fileExists: () => false,
      run: () => ({ status: 0, stdout: '', stderr: '' }),
    },
  )
  assert.equal(missing.ok, false)
  assert.equal(missing.state, CHECK_FILES_STATES.FAILED)
  assert.deepEqual(missing.missingFiles, ['scripts/does-not-exist.mts'])
})
