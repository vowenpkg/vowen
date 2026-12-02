import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import os from 'node:os'
import { sourceOverride } from '../plugins/source-override.mts'
test('source overrides refuse upstream drift and preserve conservative side effects', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-override-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'source.mjs'),
    code = 'export const value = 1'
  writeFileSync(file, code)
  const plugin = sourceOverride({
    [file]: {
      sha256: createHash('sha256').update(code).digest('hex'),
      code: 'export const value = 2',
      reason: 'fixture',
    },
  })
  const context = {
    error(message) {
      throw new Error(message)
    },
  }
  assert.equal(plugin.load.call(context, file).moduleSideEffects, true)
  writeFileSync(file, 'changed')
  assert.throws(() => plugin.load.call(context, file), /upstream change/)
})
