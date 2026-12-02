import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as InputsModule from '../../../../../.vowen/scripts/lockstep/verification/inputs.mts'

interface FsOverrides {
  lstatSync?: ((target: string) => unknown) | undefined
  readdirSync?: ((target: string) => string[]) | undefined
}

const MOCK_KEY = Symbol.for('vowen.lockstep.verification.inputs.test.mocks')
const mockState: { overrides: FsOverrides } = { overrides: {} }
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const INPUTS_PATH = path.resolve(
  process.cwd(),
  '.vowen/scripts/lockstep/verification/inputs.mts',
)
const INPUTS_URL = pathToFileURL(INPUTS_PATH).href
const MOCK_FS_URL = 'mock:lockstep-inputs-fs?inputs-test=1'

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_FS_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
import * as realFs from 'node:fs'
const state = globalThis[Symbol.for('vowen.lockstep.verification.inputs.test.mocks')]
export const existsSync = realFs.existsSync
export const readFileSync = realFs.readFileSync
export const realpathSync = realFs.realpathSync
export function lstatSync(target, options) {
  if (state.overrides.lstatSync) {
    return state.overrides.lstatSync(target)
  }
  return realFs.lstatSync(target, options)
}
export function readdirSync(target, options) {
  if (state.overrides.readdirSync) {
    return state.overrides.readdirSync(target)
  }
  return realFs.readdirSync(target, options)
}
`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === INPUTS_URL && specifier === 'node:fs') {
      return { shortCircuit: true, url: MOCK_FS_URL }
    }
    return nextResolve(specifier, context)
  },
})

const { hashLockstepInputs, lockstepInputPath } = (await import(
  INPUTS_URL
)) as typeof InputsModule

function createTempDir(t: test.TestContext, prefix: string): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function resetOverrides(t: test.TestContext): void {
  mockState.overrides = {}
  t.after(() => {
    mockState.overrides = {}
  })
}

test('lockstepInputPath validates relative paths and rejects escapes or symlinks', t => {
  const root = createTempDir(t, 'lockstep-inputs-path-')
  const outside = createTempDir(t, 'lockstep-inputs-outside-')

  mkdirSync(path.join(root, 'scripts'), { recursive: true })
  const scriptFile = path.join(root, 'scripts', 'adapter.mjs')
  writeFileSync(scriptFile, 'export {}\n')

  const outsideFile = path.join(outside, 'secret.txt')
  writeFileSync(outsideFile, 'secret\n')

  assert.equal(lockstepInputPath(root, 'scripts/adapter.mjs'), scriptFile)

  assert.throws(
    () => lockstepInputPath(root, '/etc/passwd'),
    /Invalid verification input path/,
  )
  assert.throws(
    () => lockstepInputPath(root, '../escape.txt'),
    /Invalid verification input path/,
  )
  assert.throws(
    () => lockstepInputPath(root, 'scripts/../../escape.txt'),
    /Invalid verification input path/,
  )
  assert.throws(
    () => lockstepInputPath(root, 'scripts/bad\0.mjs'),
    /Invalid verification input path/,
  )

  const escapingFileLink = path.join(root, 'escape-file-link')
  symlinkSync(outsideFile, escapingFileLink)
  assert.throws(
    () => lockstepInputPath(root, 'escape-file-link'),
    /Verification input escapes the repository/,
  )

  const escapingParentLink = path.join(root, 'escape-parent-link')
  symlinkSync(path.dirname(root), escapingParentLink)
  assert.throws(
    () => lockstepInputPath(root, 'escape-parent-link'),
    /Verification input escapes the repository/,
  )

  const internalLink = path.join(root, 'internal-link.mjs')
  symlinkSync(scriptFile, internalLink)
  assert.throws(
    () => lockstepInputPath(root, 'internal-link.mjs'),
    /Verification inputs cannot be symbolic links/,
  )
})

test('hashLockstepInputs hashes files, directories, context, and root manifests deterministically', t => {
  const root = createTempDir(t, 'lockstep-inputs-hash-')
  mkdirSync(path.join(root, 'scripts'), { recursive: true })
  mkdirSync(path.join(root, 'inputs', 'nested'), { recursive: true })
  writeFileSync(path.join(root, 'scripts', 'adapter.mjs'), 'console.log(1)\n')
  writeFileSync(path.join(root, 'inputs', 'a.txt'), 'alpha\n')
  writeFileSync(path.join(root, 'inputs', 'nested', 'b.txt'), 'beta\n')

  const verification = {
    inputs: ['inputs', 'inputs/a.txt', './inputs/a.txt'],
    script: 'scripts/adapter.mjs',
  }

  const hashA = hashLockstepInputs(root, verification, { sha: 'abc' })
  const hashB = hashLockstepInputs(
    root,
    {
      inputs: ['inputs/nested/b.txt', 'inputs'],
      script: 'scripts/adapter.mjs',
    },
    { sha: 'abc' },
  )
  assert.equal(hashA, hashB)

  const hashDifferentContext = hashLockstepInputs(root, verification, {
    sha: 'def',
  })
  assert.notEqual(hashA, hashDifferentContext)

  writeFileSync(path.join(root, 'package.json'), '{"name":"demo"}\n')
  const hashWithPkg = hashLockstepInputs(root, verification, { sha: 'abc' })
  assert.notEqual(hashWithPkg, hashA)

  writeFileSync(path.join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n')
  const hashWithLock = hashLockstepInputs(root, verification, { sha: 'abc' })
  assert.notEqual(hashWithLock, hashWithPkg)

  writeFileSync(path.join(root, 'inputs', 'nested', 'b.txt'), 'beta-v2\n')
  const hashUpdatedFile = hashLockstepInputs(root, verification, { sha: 'abc' })
  assert.notEqual(hashUpdatedFile, hashWithLock)
})

test('hashLockstepInputs enforces entry count, byte size, and file-type limits', t => {
  resetOverrides(t)
  const root = createTempDir(t, 'lockstep-inputs-limits-')
  mkdirSync(path.join(root, 'dir'), { recursive: true })
  writeFileSync(path.join(root, 'script.mjs'), 'export {}\n')
  writeFileSync(path.join(root, 'dir', 'a.txt'), 'a\n')
  writeFileSync(path.join(root, 'dir', 'b.txt'), 'b\n')
  writeFileSync(path.join(root, 'dir', 'c.txt'), 'c\n')
  writeFileSync(path.join(root, 'dir', 'd.txt'), 'd\n')
  writeFileSync(path.join(root, 'dir', 'e.txt'), 'e\n')

  const tooManyInputs = Array.from(
    { length: 100_001 },
    (_, index) => `missing-${index}.txt`,
  )
  assert.throws(
    () =>
      hashLockstepInputs(
        root,
        { inputs: tooManyInputs, script: 'script.mjs' },
        {},
      ),
    /entry count limit/,
  )

  mockState.overrides = {
    readdirSync: () =>
      Array.from({ length: 100_001 }, (_, index) => `child-${index}.txt`),
  }
  assert.throws(
    () =>
      hashLockstepInputs(root, { inputs: ['dir'], script: 'script.mjs' }, {}),
    /entry count limit/,
  )

  mockState.overrides = {
    lstatSync: () => ({
      isDirectory: () => false,
      isFile: () => true,
      isSymbolicLink: () => false,
      mode: 0o10_0644,
      size: 64 * 1024 * 1024 + 1,
    }),
  }
  assert.throws(
    () =>
      hashLockstepInputs(
        root,
        { inputs: ['dir/a.txt'], script: 'script.mjs' },
        {},
      ),
    /byte size limits/,
  )

  mockState.overrides = {
    lstatSync: () => ({
      isDirectory: () => false,
      isFile: () => true,
      isSymbolicLink: () => false,
      mode: 0o10_0644,
      size: 60 * 1024 * 1024,
    }),
  }
  assert.throws(
    () =>
      hashLockstepInputs(
        root,
        {
          inputs: [
            'dir/a.txt',
            'dir/b.txt',
            'dir/c.txt',
            'dir/d.txt',
            'dir/e.txt',
          ],
          script: 'script.mjs',
        },
        {},
      ),
    /byte size limits/,
  )

  mockState.overrides = {
    lstatSync: () => ({
      isDirectory: () => false,
      isFile: () => false,
      isSymbolicLink: () => false,
      mode: 0o01_0644,
      size: 0,
    }),
  }
  assert.throws(
    () =>
      hashLockstepInputs(
        root,
        { inputs: ['dir/a.txt'], script: 'script.mjs' },
        {},
      ),
    /Unsupported verification input/,
  )
})

test.after(() => {
  hooks.deregister()
})
