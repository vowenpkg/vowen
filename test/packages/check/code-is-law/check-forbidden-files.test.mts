import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkForbiddenFiles,
  classifyForbiddenFile,
  runCheckForbiddenFilesCli,
} from '../../../../packages/check/code-is-law/check-forbidden-files.mts'

test('classifyForbiddenFile catches all forbidden categories and allows safe .env templates', () => {
  assert.equal(classifyForbiddenFile('.env.example'), undefined)
  assert.equal(classifyForbiddenFile('src/index.mts'), undefined)
  assert.equal(classifyForbiddenFile('.env')?.rule, 'forbidden-env-file')
  assert.equal(
    classifyForbiddenFile('app/.env.local')?.rule,
    'forbidden-env-file',
  )
  assert.equal(
    classifyForbiddenFile('packages/vpg/default_123.profraw')?.rule,
    'forbidden-profraw',
  )
  assert.equal(
    classifyForbiddenFile('certs/private.pem')?.rule,
    'forbidden-private-key',
  )
  assert.equal(
    classifyForbiddenFile('certs/signing.key')?.rule,
    'forbidden-private-key',
  )
  assert.equal(
    classifyForbiddenFile('sub/.DS_Store')?.rule,
    'forbidden-os-junk',
  )
  assert.equal(
    classifyForbiddenFile('data/cache.tmp')?.rule,
    'forbidden-temp-file',
  )
  assert.equal(
    classifyForbiddenFile('conformance/matrix/api.json')?.rule,
    'forbidden-lockstep-matrix',
  )
  assert.equal(
    classifyForbiddenFile('.vowen/lockstep/notes.md')?.rule,
    'forbidden-lockstep-non-json',
  )
  assert.equal(classifyForbiddenFile('.vowen/lockstep/api.json'), undefined)
  assert.equal(
    classifyForbiddenFile('.vowen/notes.md')?.rule,
    'forbidden-vowen-markdown',
  )
  assert.equal(
    classifyForbiddenFile('.vowen/scripts/setup/disabled-ca-dir/README.md'),
    undefined,
  )
  assert.equal(
    classifyForbiddenFile('test/fixtures/parse.expected.json')?.rule,
    'forbidden-expected-fixture',
  )
  assert.equal(
    classifyForbiddenFile('test/fixtures/parse.golden.json'),
    undefined,
  )
  assert.equal(
    classifyForbiddenFile('docs/MyBadGuide.md')?.rule,
    'non-kebab-markdown-name',
  )
  assert.equal(
    classifyForbiddenFile('agents/BAD_NAME.md')?.rule,
    'non-kebab-markdown-name',
  )
  assert.equal(classifyForbiddenFile('docs/good-guide.md'), undefined)
  assert.equal(classifyForbiddenFile('docs/README.md'), undefined)
  assert.equal(
    classifyForbiddenFile('.config/lint-burndown.json')?.rule,
    'forbidden-burndown-list',
  )
  assert.equal(
    classifyForbiddenFile('.config/tech-debt-allowlist.yaml')?.rule,
    'forbidden-burndown-list',
  )
})

test('checkForbiddenFiles scans directory fallback, git repo, and CLI modes', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-forbidden-files-'))
  try {
    mkdirSync(path.join(root, 'src'), { recursive: true })
    writeFileSync(path.join(root, 'src/ok.mts'), 'export {}\n')
    writeFileSync(path.join(root, '.env.example'), 'FOO=\n')
    assert.equal(checkForbiddenFiles(root).ok, true)
    assert.equal(runCheckForbiddenFilesCli([], root), 0)
    assert.equal(runCheckForbiddenFilesCli(['--json'], root), 0)

    writeFileSync(path.join(root, '.env'), 'SECRET=1\n')
    writeFileSync(path.join(root, 'default_1.profraw'), 'raw')
    const bad = checkForbiddenFiles(root)
    assert.equal(bad.ok, false)
    assert.deepEqual(
      bad.violations.map(v => v.rule),
      ['forbidden-env-file', 'forbidden-profraw'],
    )
    assert.equal(runCheckForbiddenFilesCli([], root), 1)

    // Direct list override
    const direct = checkForbiddenFiles(root, ['a.key', 'ok.mts'])
    assert.equal(direct.violations.length, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('check-forbidden-files CLI executes on live git repo and --describe', () => {
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-forbidden-files.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.match(desc.stdout, /\.env/)

  const live = checkForbiddenFiles()
  assert.equal(live.ok, true)
  assert.ok(live.scannedFiles > 0)
})
