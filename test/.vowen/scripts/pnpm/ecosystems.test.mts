import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import {
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  opendirSync,
  openSync,
  readSync,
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

interface ExecCall {
  file: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface MockState {
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  execCalls: ExecCall[]
  execFileSyncImpl: typeof execFileSync
  lstatSyncImpl: typeof lstatSync
  realpathSyncImpl: typeof realpathSync
  opendirSyncImpl: typeof opendirSync
  openSyncImpl: typeof openSync
  fstatSyncImpl: typeof fstatSync
  readSyncImpl: typeof readSync
  closeSyncImpl: typeof closeSync
  constantsOverride: Record<string, number | undefined> | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.pnpmEcosystemMocks')

const mockState: MockState = {
  platform: process.platform,
  env: process.env,
  execCalls: [],
  execFileSyncImpl: execFileSync,
  lstatSyncImpl: lstatSync,
  realpathSyncImpl: realpathSync,
  opendirSyncImpl: opendirSync,
  openSyncImpl: openSync,
  fstatSyncImpl: fstatSync,
  readSyncImpl: readSync,
  closeSyncImpl: closeSync,
  constantsOverride: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pnpm-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.pnpmEcosystemMocks')]
          export function execFileSync(file, args, options) {
            state.execCalls.push({ file, args, options })
            return state.execFileSyncImpl(file, args, options)
          }
        `,
      }
    }
    if (url === 'mock:pnpm-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs'
          const state = globalThis[Symbol.for('vowen.test.pnpmEcosystemMocks')]
          const baseConstants = { ...realFs.constants }
          export const constants = new Proxy(baseConstants, {
            get(target, prop) {
              if (state.constantsOverride && prop in state.constantsOverride) {
                return state.constantsOverride[prop]
              }
              return Reflect.get(target, prop)
            },
          })
          export const closeSync = (...args) => state.closeSyncImpl(...args)
          export const fstatSync = (...args) => state.fstatSyncImpl(...args)
          export const lstatSync = (...args) => state.lstatSyncImpl(...args)
          export const opendirSync = (...args) => state.opendirSyncImpl(...args)
          export const openSync = (...args) => state.openSyncImpl(...args)
          export const readSync = (...args) => state.readSyncImpl(...args)
          export const realpathSync = (...args) => state.realpathSyncImpl(...args)
        `,
      }
    }
    if (url === 'mock:pnpm-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.pnpmEcosystemMocks')]
          const proc = {
            get platform() {
              return state.platform
            },
            get env() {
              return state.env
            },
          }
          export default proc
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/pnpm/ecosystems.mts')) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:pnpm-child-process' }
      }
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:pnpm-fs' }
      }
      if (specifier === 'node:process') {
        return { shortCircuit: true, url: 'mock:pnpm-process' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  pnpmEcosystemFiles,
  pnpmEcosystemFingerprint,
  pnpmEcosystemOwnership,
  readPnpmEcosystemOwnership,
} = await import('../../../../.vowen/scripts/pnpm/ecosystems.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.platform = process.platform
  mockState.env = process.env
  mockState.execCalls.length = 0
  mockState.execFileSyncImpl = execFileSync
  mockState.lstatSyncImpl = lstatSync
  mockState.realpathSyncImpl = realpathSync
  mockState.opendirSyncImpl = opendirSync
  mockState.openSyncImpl = openSync
  mockState.fstatSyncImpl = fstatSync
  mockState.readSyncImpl = readSync
  mockState.closeSyncImpl = closeSync
  mockState.constantsOverride = undefined
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pnpm-ecosystems-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return realpathSync(dir)
}

function expectedFingerprint(
  ownership: { cargo: boolean; python: boolean },
  entries: Array<[string, Buffer | string]>,
): string {
  const hash = crypto.createHash('sha256').update(JSON.stringify(ownership))
  for (const [relative, content] of entries) {
    const bytes = typeof content === 'string' ? Buffer.from(content) : content
    hash.update(JSON.stringify([relative, bytes.length])).update(bytes)
  }
  return hash.digest('hex')
}

test('pnpmEcosystemOwnership validates configuration objects and sections', () => {
  for (const bad of [null, undefined, 'str', 42, true, []]) {
    assert.throws(() => pnpmEcosystemOwnership(bad), {
      name: 'TypeError',
      message: /Invalid pnpm configuration/,
    })
  }

  assert.deepEqual(pnpmEcosystemOwnership({}), {
    cargo: false,
    python: false,
  })
  assert.deepEqual(pnpmEcosystemOwnership({ cargo: null, python: undefined }), {
    cargo: false,
    python: false,
  })
  assert.deepEqual(
    pnpmEcosystemOwnership({ cargo: {}, python: { enabled: false } }),
    { cargo: false, python: false },
  )
  assert.deepEqual(
    pnpmEcosystemOwnership({
      cargo: { enabled: true },
      python: { enabled: true },
    }),
    { cargo: true, python: true },
  )

  for (const [section, badValue] of [
    ['cargo', 'yes'],
    ['cargo', []],
    ['cargo', { enabled: 'true' }],
    ['python', 123],
    ['python', { enabled: 1 }],
  ] as const) {
    assert.throws(() => pnpmEcosystemOwnership({ [section]: badValue }), {
      name: 'TypeError',
      message: new RegExp(`Invalid pnpm ${section} setting`),
    })
  }
})

test('readPnpmEcosystemOwnership reads inline config or queries pnpm CLI', () => {
  resetMocks()

  // Inline config avoids child_process
  assert.deepEqual(
    readPnpmEcosystemOwnership('/unused', {
      config: { cargo: { enabled: true } },
    }),
    { cargo: true, python: false },
  )
  assert.equal(mockState.execCalls.length, 0)

  // Non-windows invocation strips BASH_ENV and sets VOWEN_PURL_GUARD_ACTIVE_PNPM
  mockState.platform = 'linux'
  mockState.env = {
    PATH: '/usr/bin',
    BASH_ENV: '/tmp/evil.sh',
  }
  mockState.execFileSyncImpl = (() =>
    JSON.stringify({
      python: { enabled: true },
    })) as unknown as typeof execFileSync

  assert.deepEqual(readPnpmEcosystemOwnership('/repo/root'), {
    cargo: false,
    python: true,
  })
  assert.equal(mockState.execCalls.length, 1)
  assert.equal(mockState.execCalls[0]?.file, 'pnpm')
  assert.deepEqual(mockState.execCalls[0]?.args, ['config', 'list', '--json'])
  assert.equal(mockState.execCalls[0]?.options['cwd'], '/repo/root')
  const passedEnv = mockState.execCalls[0]?.options['env'] as NodeJS.ProcessEnv
  assert.equal(passedEnv['VOWEN_PURL_GUARD_ACTIVE_PNPM'], '1')
  assert.equal('BASH_ENV' in passedEnv, false)

  // Windows invocation wraps pnpm via bash
  resetMocks()
  mockState.platform = 'win32'
  mockState.execFileSyncImpl = (() =>
    JSON.stringify({
      cargo: { enabled: true },
    })) as unknown as typeof execFileSync

  assert.deepEqual(readPnpmEcosystemOwnership('C:\\repo'), {
    cargo: true,
    python: false,
  })
  assert.equal(mockState.execCalls[0]?.file, 'bash')
  assert.deepEqual(mockState.execCalls[0]?.args, [
    '-c',
    'exec pnpm "$@"',
    'pnpm',
    'config',
    'list',
    '--json',
  ])
})

test('readPnpmEcosystemOwnership classifies pnpm config failures', () => {
  const cases: Array<{
    name: string
    impl: () => never
    expectedCode: string
  }> = [
    {
      name: 'EACCES',
      impl: () => {
        throw Object.assign(new Error('eacces'), { code: 'EACCES' })
      },
      expectedCode: 'EACCES',
    },
    {
      name: 'ENOENT',
      impl: () => {
        throw Object.assign(new Error('enoent'), { code: 'ENOENT' })
      },
      expectedCode: 'ENOENT',
    },
    {
      name: 'ENOBUFS',
      impl: () => {
        throw Object.assign(new Error('enobufs'), { code: 'ENOBUFS' })
      },
      expectedCode: 'ENOBUFS',
    },
    {
      name: 'ETIMEDOUT',
      impl: () => {
        throw Object.assign(new Error('etimedout'), { code: 'ETIMEDOUT' })
      },
      expectedCode: 'ETIMEDOUT',
    },
    {
      name: 'ERR_PNPM_* on error.code',
      impl: () => {
        throw Object.assign(new Error('pnpm err'), {
          code: 'ERR_PNPM_WORKSPACE_ERROR',
        })
      },
      expectedCode: 'ERR_PNPM_WORKSPACE_ERROR',
    },
    {
      name: 'ERR_PNPM_* in stderr string',
      impl: () => {
        throw Object.assign(new Error('failed'), {
          code: 'OTHER',
          stderr: 'ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND: missing',
          stdout: null,
        })
      },
      expectedCode: 'ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND',
    },
    {
      name: 'ERR_PNPM_* in stdout Buffer',
      impl: () => {
        throw Object.assign(new Error('failed'), {
          stderr: 123,
          stdout: Buffer.from('problem ERR_PNPM_OUTDATED_LOCKFILE happened'),
        })
      },
      expectedCode: 'ERR_PNPM_OUTDATED_LOCKFILE',
    },
    {
      name: 'numeric exit status',
      impl: () => {
        throw Object.assign(new Error('exited'), {
          stderr: 'no pnpm code here',
          status: 7,
        })
      },
      expectedCode: 'EXIT_7',
    },
    {
      name: 'known signal',
      impl: () => {
        throw Object.assign(new Error('killed'), {
          status: null,
          signal: 'SIGTERM',
        })
      },
      expectedCode: 'SIGNAL_SIGTERM',
    },
    {
      name: 'unknown signal falls back to CONFIG_FAILED',
      impl: () => {
        throw Object.assign(new Error('other'), {
          signal: 'SIGUSR1',
        })
      },
      expectedCode: 'CONFIG_FAILED',
    },
    {
      name: 'non-object thrown falls back to CONFIG_FAILED',
      impl: () => {
        throw 'plain-string-error'
      },
      expectedCode: 'CONFIG_FAILED',
    },
  ]

  for (const tc of cases) {
    resetMocks()
    mockState.execFileSyncImpl = tc.impl as unknown as typeof execFileSync
    assert.throws(
      () => readPnpmEcosystemOwnership('/repo'),
      (err: Error & { code?: string }) => {
        assert.equal(err.code, tc.expectedCode, tc.name)
        assert.match(err.message, /Cannot read pnpm ecosystem ownership/)
        return true
      },
    )
  }

  // Invalid JSON triggers INVALID_JSON via SyntaxError
  resetMocks()
  mockState.execFileSyncImpl = (() =>
    '{not-json') as unknown as typeof execFileSync
  assert.throws(
    () => readPnpmEcosystemOwnership('/repo'),
    (err: Error & { code?: string }) => {
      assert.equal(err.code, 'INVALID_JSON')
      return true
    },
  )
})

test('pnpmEcosystemFiles collects sorted ecosystem files and respects skips', t => {
  resetMocks()
  const root = makeTempDir(t)

  writeFileSync(path.join(root, 'Cargo.toml'), '[package]\nname = "a"\n')
  writeFileSync(path.join(root, 'Cargo.lock'), '# lock\n')
  writeFileSync(path.join(root, 'pyproject.toml'), '[project]\nname = "p"\n')
  writeFileSync(path.join(root, 'pylock.toml'), '# pylock\n')
  writeFileSync(path.join(root, 'package.json'), '{}')

  mkdirSync(path.join(root, 'packages', 'sub'), { recursive: true })
  writeFileSync(path.join(root, 'packages', 'sub', 'Cargo.toml'), '')
  writeFileSync(path.join(root, 'packages', 'sub', 'pylock.toml'), '')

  // Skipped directories (exact names and -bundled / -vendored suffixes)
  for (const skip of [
    '.git',
    'node_modules',
    'target',
    'foo-bundled',
    'bar-vendored',
  ]) {
    mkdirSync(path.join(root, skip), { recursive: true })
    writeFileSync(path.join(root, skip, 'Cargo.toml'), 'ignored')
    writeFileSync(path.join(root, skip, 'pyproject.toml'), 'ignored')
  }

  // Symlinked file and symlinked directory are skipped
  writeFileSync(path.join(root, 'external-target.toml'), 'ext')
  symlinkSync(
    path.join(root, 'external-target.toml'),
    path.join(root, 'packages', 'Cargo.lock'),
  )
  mkdirSync(path.join(root, 'packages', 'real-dir'), { recursive: true })
  symlinkSync(
    path.join(root, 'packages', 'real-dir'),
    path.join(root, 'packages', 'linked-dir'),
  )

  // Neither enabled -> empty without scanning
  assert.deepEqual(
    pnpmEcosystemFiles(root, { cargo: false, python: false }),
    [],
  )

  assert.deepEqual(pnpmEcosystemFiles(root, { cargo: true, python: false }), [
    'Cargo.lock',
    'Cargo.toml',
    'packages/sub/Cargo.toml',
  ])

  assert.deepEqual(pnpmEcosystemFiles(root, { cargo: false, python: true }), [
    'packages/sub/pylock.toml',
    'pylock.toml',
    'pyproject.toml',
  ])

  // Symlinked root resolves via realpathSync
  const aliasParent = makeTempDir(t)
  const symlinkRoot = path.join(aliasParent, 'repo-link')
  symlinkSync(root, symlinkRoot)
  assert.deepEqual(
    pnpmEcosystemFiles(symlinkRoot, { cargo: true, python: true }),
    [
      'Cargo.lock',
      'Cargo.toml',
      'packages/sub/Cargo.toml',
      'packages/sub/pylock.toml',
      'pylock.toml',
      'pyproject.toml',
    ],
  )
})

test('pnpmEcosystemFiles enforces maxEntries and detects directory tampering', t => {
  resetMocks()
  const root = makeTempDir(t)
  mkdirSync(path.join(root, 'a'), { recursive: true })
  writeFileSync(path.join(root, 'a', 'Cargo.toml'), '')
  writeFileSync(path.join(root, 'Cargo.lock'), '')

  assert.throws(
    () =>
      pnpmEcosystemFiles(
        root,
        { cargo: true, python: false },
        { maxEntries: 1 },
      ),
    {
      message: /Saw more than 1 entries/,
    },
  )

  // Non-directory / realpath mismatch in capturePnpmDirectory
  resetMocks()
  mockState.realpathSyncImpl = (target => {
    if (String(target) === path.join(root, 'a')) {
      return '/somewhere/else'
    }
    return realpathSync(target)
  }) as typeof realpathSync

  assert.throws(
    () => pnpmEcosystemFiles(root, { cargo: true, python: false }),
    {
      message: /Pnpm input directory changed/,
    },
  )

  // Directory inode/dev changed between discovery and opendirSync
  resetMocks()
  let lstatCallsForSub = 0
  mockState.lstatSyncImpl = ((target, ...rest) => {
    const stat = lstatSync(target, ...(rest as []))
    if (String(target) === path.join(root, 'a')) {
      lstatCallsForSub += 1
      if (lstatCallsForSub >= 3) {
        return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, {
          ino: stat.ino + 999,
        })
      }
    }
    return stat
  }) as typeof lstatSync

  assert.throws(
    () => pnpmEcosystemFiles(root, { cargo: true, python: false }),
    {
      message: /Wanted the directory recorded during discovery/,
    },
  )
})

test('pnpmEcosystemFingerprint computes deterministic hashes and enforces maxBytes', t => {
  resetMocks()
  const root = makeTempDir(t)
  mkdirSync(path.join(root, 'crate'), { recursive: true })
  writeFileSync(path.join(root, 'crate', 'Cargo.toml'), 'cargo-content')
  writeFileSync(path.join(root, 'pyproject.toml'), 'python-content')

  // Disabled ecosystems -> empty fingerprint
  assert.equal(
    pnpmEcosystemFingerprint(root, {
      config: { cargo: { enabled: false }, python: { enabled: false } },
    }),
    '',
  )

  const ownership = { cargo: true, python: true }
  const fp = pnpmEcosystemFingerprint(root, {
    config: {
      cargo: { enabled: true },
      python: { enabled: true },
    },
  })
  assert.equal(
    fp,
    expectedFingerprint(ownership, [
      ['crate/Cargo.toml', 'cargo-content'],
      ['pyproject.toml', 'python-content'],
    ]),
  )

  // Exceeding remaining maxBytes across multiple files fails
  assert.throws(
    () =>
      pnpmEcosystemFingerprint(root, {
        config: {
          cargo: { enabled: true },
          python: { enabled: true },
        },
        maxBytes: 20,
      }),
    {
      message: /Cannot fingerprint pnpm ecosystem input/,
    },
  )
})

test('readPnpmInput guards against file mutations, partial reads, and missing constants', t => {
  resetMocks()
  const root = makeTempDir(t)
  const filePath = path.join(root, 'Cargo.toml')
  writeFileSync(filePath, 'abcdef')

  // Missing O_NOFOLLOW / O_NONBLOCK constants fallback to 0 + partial read chunks succeed
  mockState.constantsOverride = {
    O_NOFOLLOW: undefined,
    O_NONBLOCK: undefined,
  }
  let readCall = 0
  mockState.readSyncImpl = ((fd, buffer, offset, length, position) => {
    readCall += 1
    if (readCall <= 2) {
      return readSync(fd, buffer, offset, Math.min(3, length), position)
    }
    return readSync(fd, buffer, offset, length, position)
  }) as typeof readSync

  const partialFp = pnpmEcosystemFingerprint(root, {
    config: { cargo: { enabled: true } },
  })
  assert.equal(
    partialFp,
    expectedFingerprint({ cargo: true, python: false }, [
      ['Cargo.toml', 'abcdef'],
    ]),
  )

  // lstatSync says not a regular file
  resetMocks()
  mockState.lstatSyncImpl = ((target, ...rest) => {
    const stat = lstatSync(target, ...(rest as []))
    if (String(target) === filePath) {
      return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, {
        isFile: () => false,
      })
    }
    return stat
  }) as typeof lstatSync
  assert.throws(
    () =>
      pnpmEcosystemFingerprint(root, {
        config: { cargo: { enabled: true } },
      }),
    { message: /Cannot fingerprint pnpm ecosystem input/ },
  )

  // fstatSync reports changed file while opening (and closeSync is still invoked)
  resetMocks()
  let closed = 0
  mockState.closeSyncImpl = (fd => {
    closed += 1
    return closeSync(fd)
  }) as typeof closeSync
  mockState.fstatSyncImpl = ((fd, ...rest) => {
    const stat = fstatSync(fd, ...(rest as []))
    return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, {
      size: stat.size + 1,
    })
  }) as typeof fstatSync
  assert.throws(
    () =>
      pnpmEcosystemFingerprint(root, {
        config: { cargo: { enabled: true } },
      }),
    { message: /Pnpm input changed while opening/ },
  )
  assert.equal(closed, 1)

  // readSync returns 0 before expected EOF
  resetMocks()
  mockState.readSyncImpl = (() => 0) as unknown as typeof readSync
  assert.throws(
    () =>
      pnpmEcosystemFingerprint(root, {
        config: { cargo: { enabled: true } },
      }),
    { message: /Pnpm input changed while reading/ },
  )

  // readSync returns non-zero after expected EOF (file grew while reading)
  resetMocks()
  let eofCheck = 0
  mockState.readSyncImpl = ((fd, buffer, offset, length, position) => {
    eofCheck += 1
    if (eofCheck === 2) {
      buffer[offset] = 65
      return 1
    }
    return readSync(fd, buffer, offset, length, position)
  }) as typeof readSync
  assert.throws(
    () =>
      pnpmEcosystemFingerprint(root, {
        config: { cargo: { enabled: true } },
      }),
    { message: /Pnpm input grew while reading/ },
  )
})
