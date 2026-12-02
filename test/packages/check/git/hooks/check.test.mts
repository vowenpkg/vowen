import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

const checkPath = path.join(process.cwd(), 'packages/check/git/hooks/check.cjs')
const require = createRequire(import.meta.url)

test('check forwards args to global runCheck', t => {
  const g = globalThis as Record<string, unknown>
  const hadRunCheck = Object.hasOwn(g, 'runCheck')
  const prevRunCheck = g['runCheck']
  const calls: unknown[] = []

  g['runCheck'] = (args: unknown) => {
    calls.push(args)
  }

  t.after(() => {
    if (hadRunCheck) {
      g['runCheck'] = prevRunCheck
    } else {
      delete g['runCheck']
    }
  })

  delete require.cache[checkPath]
  const mod = require(checkPath) as { check: (args: unknown) => void }
  const sampleArgs = ['--strict', 'file.ts']
  mod.check(sampleArgs)

  assert.deepEqual(calls, [sampleArgs])
})
