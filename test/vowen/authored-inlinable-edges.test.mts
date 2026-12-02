import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  safeDelete,
  safeDeleteSync,
} from '../../packages/pasta/src/safe-delete.mts'
import { readJson } from '../../packages/pasta/src/read-json.mts'
import { run } from '../../packages/pasta/src/run.mts'

function directory(t) {
  const root = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-utility-edge-')),
  )
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('safe deletion rejects symlink roots and filesystem-root boundaries while preserving owned files', async t => {
  const root = directory(t)
  const target = path.join(root, 'keep')
  writeFileSync(target, 'keep')
  const alias = path.join(root, 'alias')
  symlinkSync(root, alias, 'dir')
  for (const boundary of [alias, path.parse(root).root]) {
    // Even a regression in root rejection can reach only this owned temporary file.
    const relative =
      boundary === alias ? 'keep' : path.relative(boundary, target)
    const message =
      boundary === alias
        ? 'Delete root must not be a symlink'
        : 'Refusing filesystem root as deletion boundary'
    assert.throws(() => safeDeleteSync(relative, { root: boundary }), {
      message,
    })
    await assert.rejects(safeDelete(relative, { root: boundary }), { message })
    assert.equal(readFileSync(target, 'utf8'), 'keep')
  }
})

test('safe deletion rejects non-directory ancestors and asynchronous calls without a root', async t => {
  const root = directory(t)
  writeFileSync(path.join(root, 'file'), 'owned')
  assert.throws(() => safeDeleteSync('file/child', { root }), {
    message: 'Delete ancestor is not a directory',
  })
  await assert.rejects(safeDelete('file/child', { root }), {
    message: 'Delete ancestor is not a directory',
  })
  await assert.rejects(safeDelete('file'), {
    name: 'TypeError',
    message: 'An explicit root is required',
  })
  assert.equal(readFileSync(path.join(root, 'file'), 'utf8'), 'owned')
})

test('JSON read errors retain the caller file and original syntax or filesystem cause', t => {
  const root = directory(t)
  const file = path.join(root, 'broken.json')
  writeFileSync(file, '{')
  assert.throws(
    () => readJson(file),
    error => {
      assert.ok(error instanceof Error)
      assert.ok(error.message.startsWith(`Cannot read JSON from ${file}: `))
      assert.ok(error.cause instanceof SyntaxError)
      assert.ok(error.message.endsWith(error.cause.message))
      return true
    },
  )
  const missing = path.join(root, 'missing.json')
  assert.throws(
    () => readJson(missing),
    error => {
      assert.ok(error instanceof Error)
      assert.ok(error.message.includes(missing))
      assert.equal(error.cause.code, 'ENOENT')
      return true
    },
  )
  assert.equal(readFileSync(file, 'utf8'), '{')
  assert.equal(existsSync(missing), false)
})

test('argument-array execution reports launch failures and stdout-only or empty process failures', t => {
  const root = directory(t)
  const missing = path.join(root, 'missing-executable')
  assert.throws(
    () => run(missing),
    error => {
      assert.equal(error.code, 'ENOENT')
      assert.equal(error.path, missing)
      return true
    },
  )
  assert.throws(
    () =>
      run(process.execPath, [
        '-e',
        'process.stdout.write("owned stdout");process.exit(7)',
      ]),
    { message: `${process.execPath} failed (7): owned stdout` },
  )
  assert.throws(() => run(process.execPath, ['-e', 'process.exit(9)']), {
    message: `${process.execPath} failed (9): `,
  })
  assert.equal(existsSync(missing), false)
})

test('the check runner also executes as an unmodified script in a Node VM without a module binding', t => {
  const root = directory(t)
  const script = path.join(root, 'owned-check.cjs')
  const marker = path.join(root, 'check-result.json')
  writeFileSync(
    script,
    `require('node:fs').writeFileSync(process.argv[2], JSON.stringify({ args: process.argv.slice(3), execPath: process.execPath }))`,
  )
  const url = new URL('../../packages/pasta/src/run-check.cjs', import.meta.url)
    .href
  const code = `
    const { readFileSync } = require('node:fs')
    const vm = require('node:vm')
    const context = vm.createContext({ require, process })
    vm.runInContext(readFileSync(new URL(${JSON.stringify(url)}), 'utf8'), context, { filename: ${JSON.stringify(url)} })
    context.runCheck(${JSON.stringify([script, marker, 'argument with spaces', '--owned-flag'])})
    console.log(JSON.stringify({ hasModule: Object.hasOwn(context, 'module'), runner: typeof context.runCheck, exitCode: process.exitCode }))
  `
  const result = spawnSync(process.execPath, ['-e', code], {
    encoding: 'utf8',
    env: { ...process.env },
    timeout: 10_000,
  })
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.equal(result.signal, null)
  assert.deepEqual(JSON.parse(result.stdout), {
    hasModule: false,
    runner: 'function',
    exitCode: 0,
  })
  assert.deepEqual(JSON.parse(readFileSync(marker, 'utf8')), {
    args: ['argument with spaces', '--owned-flag'],
    execPath: process.execPath,
  })
})
