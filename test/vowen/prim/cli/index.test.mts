import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { apply, plan } from '../../../../src/vowen/plan.mts'

test('copied primordial lint reports constructor aliases with useful locations', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-prim-lint-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  apply(plan(root, ['lint/primordials']))
  const scanDir = path.join(root, 'src')
  mkdirSync(scanDir)
  const file = path.join(scanDir, 'example.mts')
  writeFileSync(file, 'const { Array, Set: SetCtor } = primordials\n')
  const { lintSource } = await import(
    pathToFileURL(path.join(root, '.vowen/scripts/cli/prim/src/index.mjs')).href
  )
  const findings = lintSource({ targetRoot: root, scanDir })
  assert.equal(findings.length, 1)
  assert.equal(findings[0].rule, 'ctor-rename')
  assert.equal(findings[0].name, 'Array')
  assert.equal(findings[0].expected, 'ArrayCtor')
  assert.equal(findings[0].file, 'src/example.mts')
  assert.equal(findings[0].line, 1)
  writeFileSync(
    file,
    'const { Array: ArrayCtor, Set: SetCtor } = primordials\n',
  )
  assert.deepEqual(lintSource({ targetRoot: root, scanDir }), [])
})

test('copied primordial CLI previews, applies and preserves observable results', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-prim-consumer-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  apply(plan(root, ['cli/prim', 'utility/primordials/object']))
  mkdirSync(path.join(root, 'src'))
  const file = path.join(root, 'src/example.mjs')
  const original = "export const answer = Object.keys({ '😀': 1, b: 2 })\n"
  writeFileSync(file, original)
  function run(...flags: string[]) {
    const result = spawnSync(
      process.execPath,
      [
        path.join(root, '.vowen/scripts/cli/prim/bin/prim.mjs'),
        'mod',
        '--target',
        root,
        '--json',
        ...flags,
      ],
      { cwd: root, encoding: 'utf8', timeout: 30_000 },
    )
    assert.equal(result.status, 0, result.stderr + result.stdout)
    return JSON.parse(result.stdout)
  }
  run()
  assert.equal(readFileSync(file, 'utf8'), original)
  run('--apply')
  assert.deepEqual((await import(pathToFileURL(file).href)).answer, ['😀', 'b'])
  const applied = readFileSync(file, 'utf8')
  run('--apply')
  assert.equal(readFileSync(file, 'utf8'), applied)
  const unsupported = spawnSync(
    process.execPath,
    [
      path.join(root, '.vowen/scripts/cli/prim/bin/prim.mjs'),
      'mod',
      '--target',
      root,
      '--ai-disambiguate',
    ],
    { cwd: root, encoding: 'utf8', timeout: 30_000 },
  )
  assert.notEqual(unsupported.status, 0)
  assert.equal(readFileSync(file, 'utf8'), applied)
})

test('primordial migration preserves shadowed and optional custom calls', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-prim-custom-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  apply(plan(root, ['cli/prim', 'utility/primordials/object']))
  mkdirSync(path.join(root, 'src'))
  const file = path.join(root, 'src/example.mjs')
  writeFileSync(
    file,
    "const Object = { keys() { return ['custom'] } }\n" +
      'export const answer = Object.keys()\n' +
      'export const optional = Object?.keys()\n' +
      "export const computed = Object['keys']()\n",
  )
  const result = spawnSync(
    process.execPath,
    [
      path.join(root, '.vowen/scripts/cli/prim/bin/prim.mjs'),
      'mod',
      '--target',
      root,
      '--apply',
      '--json',
    ],
    { cwd: root, encoding: 'utf8', timeout: 30_000 },
  )
  assert.equal(result.status, 0, result.stderr + result.stdout)
  const output = await import(pathToFileURL(file).href)
  assert.deepEqual(output.answer, ['custom'])
  assert.deepEqual(output.optional, ['custom'])
  assert.deepEqual(output.computed, ['custom'])
})
