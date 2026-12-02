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
import { pathToFileURL } from 'node:url'
import { lintSource } from '../src/lint.mts'
import { transformPrimordials } from '../src/transform.mts'

test('local lint and transformation preserve values without changing the input file', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-prim-check-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const scanDir = path.join(root, 'src')
  const surface = path.join(root, 'primordials')
  mkdirSync(scanDir)
  mkdirSync(surface)
  writeFileSync(
    path.join(surface, 'object.mjs'),
    'export const ObjectKeys = Object.keys\n',
  )
  const file = path.join(scanDir, 'entry.mjs')
  writeFileSync(file, 'const { Array } = primordials\n')
  const findings = lintSource({ targetRoot: root, scanDir })
  assert.equal(findings.length, 1)
  assert.equal(findings[0].expected, 'ArrayCtor')
  const source = "export const value = Object.keys({ '😀': 1, a: 2 })\n"
  writeFileSync(file, source)
  const result = await transformPrimordials(source, file, {
    surface,
    include: id => id === file,
  })
  assert.ok(result)
  assert.equal(readFileSync(file, 'utf8'), source)
  const output = path.join(scanDir, 'output.mjs')
  writeFileSync(output, result.code)
  assert.deepEqual((await import(pathToFileURL(output).href)).value, [
    '😀',
    'a',
  ])
})
