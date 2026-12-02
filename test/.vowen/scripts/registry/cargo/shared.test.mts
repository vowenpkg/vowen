import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

interface CaptureCall {
  args: string[]
  cmd: string
  cwd: string
}

interface SharedMockState {
  calls: CaptureCall[]
  rootPath: string
  runCaptureHandler: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<{ code: number; stdout: string }>
}

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-cargo-shared-'))
const MOCK_KEY = Symbol.for('vowen.test.cargoSharedMocks')

const mockState: SharedMockState = {
  calls: [],
  rootPath: tempRoot,
  runCaptureHandler: async () => ({ code: 0, stdout: '{"packages":[]}' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cargo-shared-parent') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoSharedMocks')]
          export const rootPath = state.rootPath
          export async function runCapture(cmd, args, cwd) {
            state.calls.push({ cmd, args, cwd })
            return state.runCaptureHandler(cmd, args, cwd)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/registry/cargo/shared.mts',
      ) &&
      specifier === '../shared.mts'
    ) {
      return { shortCircuit: true, url: 'mock:cargo-shared-parent' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  cratePath,
  crateSha256,
  isPublishable,
  readCargoPackage,
  readPublishableCargoPackages,
} = await import('../../../../../.vowen/scripts/registry/cargo/shared.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
})

function resetMocks(): void {
  mockState.calls.length = 0
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: '{"packages":[]}',
  })
}

test('isPublishable handles null, undefined, arrays, and non-arrays', () => {
  assert.equal(isPublishable(null), true)
  assert.equal(isPublishable(undefined), true)
  assert.equal(isPublishable(['crates-io']), true)
  assert.equal(isPublishable([]), false)
  assert.equal(isPublishable(false), false)
  assert.equal(isPublishable('crates-io'), false)
  assert.equal(isPublishable({}), false)
})

test('readPublishableCargoPackages parses publishable crates and passes cwd', async () => {
  resetMocks()
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: JSON.stringify({
      packages: [
        {
          manifest_path: '/repo/crates/private/Cargo.toml',
          name: 'private-crate',
          publish: [],
          version: '0.1.0',
        },
        {
          manifest_path: '/repo/crates/a/Cargo.toml',
          name: 'crate-a',
          publish: null,
          repository: 'https://github.com/example-org/vowen',
          version: '1.2.3',
        },
        {
          manifest_path: '/repo/crates/b/Cargo.toml',
          name: 'crate-b',
          publish: ['crates-io'],
          repository: '',
          version: '2.0.0',
        },
      ],
    }),
  })

  const customCwd = path.join(tempRoot, 'other-repo')
  const packages = await readPublishableCargoPackages(customCwd)
  assert.deepEqual(packages, [
    {
      manifestPath: '/repo/crates/a/Cargo.toml',
      name: 'crate-a',
      repository: 'https://github.com/example-org/vowen',
      version: '1.2.3',
    },
    {
      manifestPath: '/repo/crates/b/Cargo.toml',
      name: 'crate-b',
      version: '2.0.0',
    },
  ])
  assert.deepEqual(mockState.calls, [
    {
      args: ['metadata', '--format-version', '1', '--no-deps'],
      cmd: 'cargo',
      cwd: customCwd,
    },
  ])
})

test('readPublishableCargoPackages handles missing packages array and defaults cwd to rootPath', async () => {
  resetMocks()
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: JSON.stringify({}),
  })
  const packages = await readPublishableCargoPackages()
  assert.deepEqual(packages, [])
  assert.equal(mockState.calls[0]!.cwd, tempRoot)
})

test('readPublishableCargoPackages throws on non-zero exit, bad JSON, or missing fields', async () => {
  resetMocks()
  mockState.runCaptureHandler = async () => ({ code: 101, stdout: '' })
  await assert.rejects(
    () => readPublishableCargoPackages(),
    /`cargo metadata` exited 101/,
  )

  mockState.runCaptureHandler = async () => ({ code: 0, stdout: '{bad json' })
  await assert.rejects(
    () => readPublishableCargoPackages(),
    /could not parse `cargo metadata` JSON output/,
  )

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: JSON.stringify({
      packages: [{ manifest_path: '/Cargo.toml', name: 123, version: '1.0.0' }],
    }),
  })
  await assert.rejects(
    () => readPublishableCargoPackages(),
    /missing name\/version\/manifest_path/,
  )

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: JSON.stringify({
      packages: [{ manifest_path: '/Cargo.toml', name: 'x' }],
    }),
  })
  await assert.rejects(
    () => readPublishableCargoPackages(),
    /missing name\/version\/manifest_path/,
  )

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: JSON.stringify({
      packages: [{ name: 'x', version: '1.0.0' }],
    }),
  })
  await assert.rejects(
    () => readPublishableCargoPackages(),
    /missing name\/version\/manifest_path/,
  )
})

test('readCargoPackage handles zero, single, multi, and --package selection', async () => {
  resetMocks()
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: JSON.stringify({ packages: [{ name: 'priv', publish: [] }] }),
  })
  await assert.rejects(() => readCargoPackage(), /no publishable package found/)

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: JSON.stringify({
      packages: [
        {
          manifest_path: '/a/Cargo.toml',
          name: 'alpha',
          version: '0.1.0',
        },
      ],
    }),
  })
  assert.deepEqual(await readCargoPackage(), {
    manifestPath: '/a/Cargo.toml',
    name: 'alpha',
    version: '0.1.0',
  })

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: JSON.stringify({
      packages: [
        { manifest_path: '/a/Cargo.toml', name: 'alpha', version: '0.1.0' },
        { manifest_path: '/b/Cargo.toml', name: 'beta', version: '0.2.0' },
      ],
    }),
  })
  await assert.rejects(
    () => readCargoPackage(),
    /2 publishable packages \(alpha, beta\); ambiguous/,
  )
  assert.deepEqual(await readCargoPackage('beta'), {
    manifestPath: '/b/Cargo.toml',
    name: 'beta',
    version: '0.2.0',
  })
  await assert.rejects(
    () => readCargoPackage('gamma'),
    /--package gamma is not a publishable package\. Publishable: alpha, beta\./,
  )
})

test('cratePath and crateSha256 resolve target package path and compute sha256', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cargo-sha-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  assert.equal(
    cratePath('my-crate', '1.2.3'),
    path.join(tempRoot, 'target', 'package', 'my-crate-1.2.3.crate'),
  )

  const filePath = path.join(dir, 'my-crate-1.2.3.crate')
  const payload = Buffer.from('crate-archive-bytes')
  writeFileSync(filePath, payload)
  const expected = crypto.createHash('sha256').update(payload).digest('hex')
  assert.equal(crateSha256(filePath), expected)
})
