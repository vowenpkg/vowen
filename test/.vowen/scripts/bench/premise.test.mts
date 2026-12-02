import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  premiseFor,
  premiseInputs,
  premiseSummary,
  repeatCount,
  specAskRepeats,
  storeEntryRepeats,
} from '../../../../.vowen/scripts/bench/premise.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/bench/premise.mts', import.meta.url),
)

test('premiseInputs rejects invalid JSON with YAML hint', () => {
  assert.throws(
    () => premiseInputs('lockfileVersion: 9.0\n'),
    /unrecognized lockfile shape.*YAML lockfiles are not supported/,
  )
})

test('premiseInputs parses vlt-lock.json nodes and edges', () => {
  const inputs = premiseInputs(
    JSON.stringify({
      nodes: {
        n1: ['ref1', 'pkg-a', 'sha512-aaa'],
        n2: ['ref2', 'pkg-a', 'sha512-aaa'],
        n3: ['ref3', 'pkg-b', ''],
        n4: 'not-an-array',
      },
      edges: {
        'root pkg-a': 'prod ^1.0.0 n1',
        'n1 pkg-a': 'prod ^1.0.0 n2',
        bare: 'dev',
        ignored: 123,
      },
    }),
  )

  assert.deepEqual(
    [...inputs.placements.entries()],
    [
      ['n1', 'sha512-aaa'],
      ['n2', 'sha512-aaa'],
    ],
  )
  assert.deepEqual(inputs.asks, [
    { name: 'pkg-a', spec: '^1.0.0' },
    { name: 'pkg-a', spec: '^1.0.0' },
    { name: 'bare', spec: '' },
  ])
  assert.deepEqual(storeEntryRepeats(inputs), {
    distinct: 1,
    total: 2,
    repeats: 1,
  })
  assert.deepEqual(specAskRepeats(inputs), {
    distinct: 2,
    total: 3,
    repeats: 1,
  })
})

test('premiseInputs parses npm/upm packages, root, and workspaces', () => {
  const inputs = premiseInputs(
    JSON.stringify({
      packages: {
        '': {
          dependencies: { a: '^1.0.0', badSpec: 42 },
          devDependencies: { vitest: '^2.0.0' },
        },
        'node_modules/a': {
          integrity: 'sha512-a',
          dependencies: { b: '^1.0.0' },
          optionalDependencies: { opt: '~1.0.0' },
          peerDependencies: { peer: '>=1.0.0' },
          devDependencies: { ignoredDev: '^9.9.9' },
        },
        'node_modules/a2': {
          integrity: 'sha512-a',
          dependencies: { b: '^1.0.0' },
        },
        'node_modules/empty': {
          integrity: '',
        },
        'node_modules/bad': 'not-an-object',
      },
      root: {
        dependencies: { r: '1.0.0' },
        devDependencies: { rdev: '2.0.0' },
      },
      workspaces: {
        'packages/ui': {
          dependencies: { a: '^1.0.0' },
          devDependencies: { lint: '1.0.0' },
        },
        'packages/invalid': null,
      },
    }),
  )

  assert.deepEqual(
    [...inputs.placements.entries()],
    [
      ['node_modules/a', 'sha512-a'],
      ['node_modules/a2', 'sha512-a'],
    ],
  )
  assert.deepEqual(inputs.asks, [
    { name: 'a', spec: '^1.0.0' },
    { name: 'vitest', spec: '^2.0.0' },
    { name: 'b', spec: '^1.0.0' },
    { name: 'opt', spec: '~1.0.0' },
    { name: 'peer', spec: '>=1.0.0' },
    { name: 'b', spec: '^1.0.0' },
    { name: 'r', spec: '1.0.0' },
    { name: 'rdev', spec: '2.0.0' },
    { name: 'a', spec: '^1.0.0' },
    { name: 'lint', spec: '1.0.0' },
  ])
})

test('premiseInputs returns empty inputs for unknown JSON objects', () => {
  const inputs = premiseInputs('{}')
  assert.equal(inputs.placements.size, 0)
  assert.equal(inputs.asks.length, 0)
})

test('repeatCount, premiseFor, and premiseSummary compute counts and formatted text', () => {
  assert.deepEqual(repeatCount([]), { distinct: 0, total: 0, repeats: 0 })
  assert.deepEqual(repeatCount(['a', 'b', 'a', 'a', 'c']), {
    distinct: 3,
    total: 5,
    repeats: 2,
  })

  const emptySummary = premiseSummary(premiseFor('{}'))
  assert.equal(emptySummary.storePercent, '0.0')
  assert.equal(emptySummary.specPercent, '0.0')
  assert.ok(emptySummary.text.includes('0 placements, 0 distinct, 0 repeats'))

  const largeSummary = premiseSummary({
    store: { distinct: 1000, total: 1500, repeats: 500 },
    specs: { distinct: 2000, total: 2500, repeats: 500 },
  })
  assert.equal(largeSummary.storePercent, '33.3')
  assert.equal(largeSummary.specPercent, '20.0')
  assert.ok(largeSummary.text.includes('1,500 placements, 1,000 distinct'))
  assert.ok(largeSummary.text.includes('2,500 edges, 2,000 distinct'))
})

test('premise.mts CLI handles missing args, valid lockfiles, and read/parse errors', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-premise-cli-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const noArgs = spawnSync(process.execPath, [SCRIPT_PATH], {
    encoding: 'utf8',
  })
  assert.equal(noArgs.status, 1)
  assert.match(
    noArgs.stderr + noArgs.stdout,
    /usage: node \.vowen\/scripts\/bench\/premise\.mts/,
  )

  const lockfilePath = path.join(dir, 'package-lock.json')
  writeFileSync(
    lockfilePath,
    JSON.stringify({
      packages: {
        'node_modules/x': {
          integrity: 'sha512-x',
          dependencies: { y: '1.0.0' },
        },
        'node_modules/x2': {
          integrity: 'sha512-x',
          dependencies: { y: '1.0.0' },
        },
      },
    }),
    'utf8',
  )

  const okRun = spawnSync(process.execPath, [SCRIPT_PATH, lockfilePath], {
    encoding: 'utf8',
  })
  assert.equal(okRun.status, 0)
  assert.match(
    okRun.stdout + okRun.stderr,
    /package-lock\.json: store entries: 2 placements, 1 distinct, 1 repeats \(50\.0%\)/,
  )

  const badRun = spawnSync(
    process.execPath,
    [SCRIPT_PATH, path.join(dir, 'missing.json')],
    { encoding: 'utf8' },
  )
  assert.equal(badRun.status, 1)
  assert.match(badRun.stderr + badRun.stdout, /ENOENT/)
})
