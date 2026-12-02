import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface CaptureResult {
  code: number
  stderr?: string | undefined
  stdout: string
}

interface CaptureCall {
  args: string[]
  cmd: string
  cwd: string
}

interface LogEntry {
  level: 'fail' | 'log'
  message: string
}

interface PackPreflightMockState {
  binEolProblems: string[]
  captureCalls: CaptureCall[]
  captureHandler: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<CaptureResult>
  logs: LogEntry[]
}

const MOCK_KEY = Symbol.for('vowen.test.packPreflightMocks')

const mockState: PackPreflightMockState = {
  binEolProblems: [],
  captureCalls: [],
  captureHandler: async () => ({ code: 0, stdout: '' }),
  logs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pack-preflight-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.packPreflightMocks')]
          export const logger = {
            fail(message) {
              state.logs.push({ level: 'fail', message })
            },
            log(message) {
              state.logs.push({ level: 'log', message })
            },
          }
          export function runCapture(cmd, args, cwd) {
            state.captureCalls.push({ cmd, args, cwd })
            return state.captureHandler(cmd, args, cwd)
          }
        `,
      }
    }
    if (url === 'mock:pack-preflight-bin-eol') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.packPreflightMocks')]
          export async function checkPackageBinEol() {
            return state.binEolProblems
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/registry/npm/pack-preflight.mts',
      )
    ) {
      if (specifier === '../shared.mts') {
        return { shortCircuit: true, url: 'mock:pack-preflight-shared' }
      }
      if (specifier === './pack-bin-attributes.mts') {
        return { shortCircuit: true, url: 'mock:pack-preflight-bin-eol' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { verifyPackedPayload } =
  await import('../../../../../.vowen/scripts/registry/npm/pack-preflight.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMocks(t: test.TestContext): string {
  const prevExecPath = process.env.npm_execpath
  delete process.env.npm_execpath
  mockState.binEolProblems = []
  mockState.captureCalls = []
  mockState.captureHandler = async () => ({ code: 0, stdout: '' })
  mockState.logs = []
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pack-preflight-'))
  t.after(() => {
    if (prevExecPath === undefined) {
      delete process.env.npm_execpath
    } else {
      process.env.npm_execpath = prevExecPath
    }
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('verifyPackedPayload fails fast when package bin gitattributes eol is not lf', async t => {
  const dir = resetMocks(t)
  mockState.binEolProblems = ['bin/cli.mjs']

  const ok = await verifyPackedPayload({
    dir,
    manifest: { bin: 'bin/cli.mjs' },
    name: '@vowen/cli',
    version: '1.2.3',
  })

  assert.equal(ok, false)
  assert.equal(mockState.captureCalls.length, 0)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'fail')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /"bin\/cli\.mjs" must resolve to eol=lf/,
  )
})

test('verifyPackedPayload fails when pnpm pack fails or tarball is missing', async t => {
  const dir = resetMocks(t)
  const tarballPath = path.join(dir, 'vowen-pkg-1.0.0.tgz')

  // Case 1: pack exits non-zero and tarball is absent.
  mockState.captureHandler = async () => ({ code: 2, stdout: '' })
  const failedAbsent = await verifyPackedPayload({
    dir,
    manifest: {},
    name: '@vowen/pkg',
    version: '1.0.0',
  })
  assert.equal(failedAbsent, false)
  assert.match(mockState.logs[0]?.message ?? '', /exit 2, tarball absent/)

  // Case 2: pack exits non-zero even though a stale tarball exists (and cleans up).
  mockState.logs = []
  writeFileSync(tarballPath, 'stale', 'utf8')
  mockState.captureHandler = async () => ({ code: 1, stdout: '' })
  const failedPresent = await verifyPackedPayload({
    dir,
    manifest: {},
    name: '@vowen/pkg',
    version: '1.0.0',
  })
  assert.equal(failedPresent, false)
  assert.match(mockState.logs[0]?.message ?? '', /exit 1, tarball present/)
  assert.equal(existsSync(tarballPath), false)

  // Case 3: pack exits 0 but tarball is absent.
  mockState.logs = []
  mockState.captureHandler = async () => ({ code: 0, stdout: '' })
  const zeroAbsent = await verifyPackedPayload({
    dir,
    manifest: {},
    name: '@vowen/pkg',
    version: '1.0.0',
  })
  assert.equal(zeroAbsent, false)
  assert.match(mockState.logs[0]?.message ?? '', /exit 0, tarball absent/)
})

test('verifyPackedPayload fails when tar listing exits non-zero', async t => {
  const dir = resetMocks(t)
  const tarballPath = path.join(dir, 'pkg-1.0.0.tgz')

  mockState.captureHandler = async (_cmd, args) => {
    if (args.includes('pack')) {
      writeFileSync(tarballPath, 'tarball-bytes', 'utf8')
      return { code: 0, stdout: '' }
    }
    return { code: 3, stdout: '' }
  }

  const ok = await verifyPackedPayload({
    dir,
    manifest: {},
    name: 'pkg',
    version: '1.0.0',
  })

  assert.equal(ok, false)
  assert.match(mockState.logs[0]?.message ?? '', /tar -tzf exited 3/)
  assert.equal(existsSync(tarballPath), false)
})

test('verifyPackedPayload fails on unreadable or mismatched packed package.json identity', async t => {
  const dir = resetMocks(t)
  const tarballPath = path.join(dir, 'custom.tgz')
  writeFileSync(tarballPath, 'tarball-bytes', 'utf8')

  // Invalid JSON inside packed package.json.
  mockState.captureHandler = async (_cmd, args) => {
    if (args[0] === '-tzf') {
      return { code: 0, stdout: 'package/package.json\n' }
    }
    return { code: 0, stdout: '{not-json' }
  }
  const badJson = await verifyPackedPayload({
    dir,
    manifest: {},
    name: 'pkg',
    tarball: tarballPath,
    version: '1.0.0',
  })
  assert.equal(badJson, false)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /packed identity undefined@undefined; wanted pkg@1\.0\.0/,
  )
  assert.equal(existsSync(tarballPath), true)

  // Non-zero tar -xOzf exit code.
  mockState.logs = []
  mockState.captureHandler = async (_cmd, args) => {
    if (args[0] === '-tzf') {
      return { code: 0, stdout: 'package/package.json\n' }
    }
    return {
      code: 1,
      stdout: JSON.stringify({ name: 'pkg', version: '1.0.0' }),
    }
  }
  const extractFailed = await verifyPackedPayload({
    dir,
    manifest: {},
    name: 'pkg',
    tarball: tarballPath,
    version: '1.0.0',
  })
  assert.equal(extractFailed, false)

  // Version mismatch.
  mockState.logs = []
  mockState.captureHandler = async (_cmd, args) => {
    if (args[0] === '-tzf') {
      return { code: 0, stdout: 'package/package.json\n' }
    }
    return {
      code: 0,
      stdout: JSON.stringify({ name: 'pkg', version: '0.9.0' }),
    }
  }
  const wrongVersion = await verifyPackedPayload({
    dir,
    manifest: {},
    name: 'pkg',
    tarball: tarballPath,
    version: '1.0.0',
  })
  assert.equal(wrongVersion, false)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /packed identity pkg@0\.9\.0; wanted pkg@1\.0\.0/,
  )
})

test('verifyPackedPayload reports missing literal files and glob patterns', async t => {
  const dir = resetMocks(t)
  const tarballPath = path.join(dir, 'custom.tgz')
  writeFileSync(tarballPath, 'tarball-bytes', 'utf8')

  mockState.captureHandler = async (_cmd, args) => {
    if (args[0] === '-tzf') {
      return {
        code: 0,
        stdout:
          'other/ignored.txt\r\npackage/package.json\r\npackage\\dist\\index.js\r\n\r\n',
      }
    }
    return {
      code: 0,
      stdout: JSON.stringify({ name: 'pkg', version: '1.0.0' }),
    }
  }

  const ok = await verifyPackedPayload({
    dir,
    manifest: {
      files: ['dist', 'README.md', 'types/*.d.ts'],
      main: 'dist/index.js',
    },
    name: 'pkg',
    tarball: tarballPath,
    version: '1.0.0',
  })

  assert.equal(ok, false)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /missing README\.md, types\/\*\.d\.ts/,
  )
})

test('verifyPackedPayload succeeds with singular and plural entries and cleans up generated tarballs', async t => {
  const dir = resetMocks(t)

  // Singular required payload entry (1 entry) using generated tarball path.
  const generatedTarball = path.join(dir, 'vowen-one-2.0.0.tgz')
  mockState.captureHandler = async (_cmd, args) => {
    if (args.includes('pack')) {
      writeFileSync(generatedTarball, 'tgz', 'utf8')
      return { code: 0, stdout: '' }
    }
    if (args[0] === '-tzf') {
      return {
        code: 0,
        stdout: ' package/package.json \n package\\dist\\index.js \n',
      }
    }
    return {
      code: 0,
      stdout: JSON.stringify({ name: '@vowen/one', version: '2.0.0' }),
    }
  }

  const singularOk = await verifyPackedPayload({
    dir,
    manifest: { main: 'dist/index.js' },
    name: '@vowen/one',
    version: '2.0.0',
  })
  assert.equal(singularOk, true)
  assert.equal(existsSync(generatedTarball), false)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /1 declared payload entry present in vowen-one-2\.0\.0\.tgz/,
  )

  // Plural required payload entries + glob pattern using supplied tarball (kept).
  mockState.logs = []
  const suppliedTarball = path.join(dir, 'release.tgz')
  writeFileSync(suppliedTarball, 'tgz', 'utf8')
  mockState.captureHandler = async (_cmd, args) => {
    if (args[0] === '-tzf') {
      return {
        code: 0,
        stdout: [
          'package/package.json',
          'package/dist/index.js',
          'package/dist/extra.js',
          'package/README.md',
        ].join('\n'),
      }
    }
    return {
      code: 0,
      stdout: JSON.stringify({ name: 'two', version: '3.0.0' }),
    }
  }

  const pluralOk = await verifyPackedPayload({
    dir,
    manifest: {
      files: ['/dist/*.js', 'README.md'],
      main: 'dist/index.js',
    },
    name: 'two',
    tarball: suppliedTarball,
    version: '3.0.0',
  })
  assert.equal(pluralOk, true)
  assert.equal(existsSync(suppliedTarball), true)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /2 declared payload entries present in two-3\.0\.0\.tgz/,
  )
})
