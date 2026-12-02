import assert from 'node:assert/strict'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

test('coverage inventory joins contracts and classifies required test context', t => {
  const sourceRoot = path.resolve(
    new URL('../../../', import.meta.url).pathname,
  )
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-quality-inventory-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(path.join(root, 'scripts/quality'), { recursive: true })
  mkdirSync(path.join(root, 'packages/check/quality'), { recursive: true })
  mkdirSync(path.join(root, 'src/vowen/catalog'), { recursive: true })
  mkdirSync(path.join(root, 'docs/audit'), { recursive: true })
  cpSync(
    path.join(sourceRoot, 'scripts/cover/inventory.mts'),
    path.join(root, 'scripts/cover/inventory.mts'),
  )
  cpSync(
    path.join(sourceRoot, 'scripts/quality/contracts.mts'),
    path.join(root, 'scripts/quality/contracts.mts'),
  )
  writeFileSync(
    path.join(root, 'packages/check/quality/modules.json'),
    JSON.stringify({
      modules: [
        {
          id: 'arrays/unique.mts',
          methods: [
            { kind: 'function', name: 'arrayUnique', line: 1, exported: true },
          ],
          storageCoupling: false,
          category: 'arrays',
          tests: ['unit'],
        },
        {
          id: 'local.mjs',
          methods: [
            { kind: 'method', name: 'uncovered', line: 2, exported: false },
          ],
          storageCoupling: true,
          category: 'process',
          tests: [],
        },
        {
          id: 'ignored.mjs',
          methods: [{ kind: 'constant', name: 'value', line: 3 }],
          storageCoupling: false,
          category: 'strings',
          tests: [],
        },
      ],
    }),
  )
  writeFileSync(
    path.join(root, 'src/vowen/catalog/lifecycle.json'),
    JSON.stringify({
      modules: {
        'arrays/unique.mts': { status: 'active' },
        'local.mjs': { status: 'archived' },
        'ignored.mjs': { status: 'active' },
      },
    }),
  )
  const run = spawnSync(
    process.execPath,
    [path.join(root, 'scripts/cover/inventory.mts')],
    {
      cwd: root,
      encoding: 'utf8',
      timeout: 10_000,
    },
  )
  assert.equal(run.status, 0, run.stderr)
  const result = JSON.parse(
    readFileSync(path.join(root, 'docs/audit/method-quality.json'), 'utf8'),
  )
  assert.equal(result.methods.length, 2)
  assert.equal(result.methods[0].fuzzContract, 'array-unique')
  assert.equal(
    result.methods[0].requiredContext,
    'input domain, expected behavior, errors and mutation contract',
  )
  assert.equal(
    result.methods[1].requiredContext,
    'caller-selected directory and isolated filesystem fixtures',
  )
  assert.equal(result.methods[1].testGeneration, 'needs contract')
})
