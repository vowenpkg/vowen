import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

type MockSpawnResult = {
  error?: Error | undefined
  status: number | null
  stderr?: Buffer | string | undefined
  stdout?: Buffer | string | undefined
}

interface InspectMockState {
  passthrough: boolean
  pnpmArgs: string[]
  pnpmCommand: string
  spawnCalls: Array<{
    args: readonly string[]
    command: string
    options: Record<string, unknown>
  }>
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => MockSpawnResult
}

const MOCK_KEY = Symbol.for('vowen.test.packInspectMocks')
const mockState: InspectMockState = {
  passthrough: false,
  pnpmArgs: ['pack', '--pack-destination', ''],
  pnpmCommand: 'pnpm',
  spawnCalls: [],
  spawnHandler: () => ({ status: 0, stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pack-inspect-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { spawnSync as nodeSpawnSync } from 'node:child_process'
          const state = globalThis[Symbol.for('vowen.test.packInspectMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            if (state.passthrough) {
              const { stdioString = true, ...spawnOptions } = options
              const encoding = Object.hasOwn(options, 'stdioString')
                ? stdioString
                  ? 'utf8'
                  : undefined
                : (options.encoding ?? 'utf8')
              return nodeSpawnSync(command, [...args], { ...spawnOptions, encoding })
            }
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:pack-inspect-pnpm-command') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.packInspectMocks')]
          export function resolvePnpmCommand(args) {
            return { command: state.pnpmCommand, args }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/pack/inspect.mts')) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:pack-inspect-child-process' }
      }
      if (specifier === '../process/pnpm-command.mts') {
        return { shortCircuit: true, url: 'mock:pack-inspect-pnpm-command' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  PACK_ENTRY_PREFIX,
  PACK_ENTRY_SCAN_MAX_BYTES,
  inspectPackedTarball,
  packAndInspect,
  pairTarListings,
  parseTarModeColumn,
  readPackEntryBytes,
  readPackEntryText,
  stripPackEntryPrefix,
} = await import('../../../../.vowen/scripts/pack/inspect.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.passthrough = false
  mockState.pnpmCommand = 'pnpm'
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => ({ status: 0, stdout: '' })
}

function createRealTarball(t: test.TestContext): {
  dir: string
  tarball: string
} {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pack-inspect-real-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const pkgDir = path.join(dir, 'package')
  mkdirSync(pkgDir, { recursive: true })
  writeFileSync(
    path.join(pkgDir, 'package.json'),
    JSON.stringify({
      name: 'fixture-pkg',
      scripts: { build: 'echo ok' },
      version: '1.0.0',
    }),
    'utf8',
  )
  writeFileSync(path.join(pkgDir, 'index.js'), 'export const x = 1\n', 'utf8')

  const tarball = path.join(dir, 'fixture.tgz')
  const created = nodeSpawnSync(
    'tar',
    ['-czf', tarball, '-C', dir, 'package'],
    {
      encoding: 'utf8',
    },
  )
  assert.equal(created.status, 0, created.stderr)
  return { dir, tarball }
}

test('constants and pure helpers parse modes, strip prefixes, and pair listings', () => {
  assert.equal(PACK_ENTRY_PREFIX, 'package/')
  assert.equal(PACK_ENTRY_SCAN_MAX_BYTES, 16 * 1024 * 1024)

  assert.equal(
    parseTarModeColumn('-rw-r--r--  0 user group 12 Nov 29 00:00 package/a.js'),
    '-rw-r--r--',
  )
  assert.equal(
    parseTarModeColumn('lrwxr-xr-x+ 0 user group 0 Nov 29 00:00 link'),
    'lrwxr-xr-x',
  )
  assert.equal(
    parseTarModeColumn('drwxr-xr-x@ 0 user group 0 Nov 29 00:00 dir/'),
    'drwxr-xr-x',
  )
  assert.equal(parseTarModeColumn('-rwsr-sr-t.'), '-rwsr-sr-t')
  assert.equal(parseTarModeColumn(''), undefined)
  assert.equal(parseTarModeColumn('total 0'), undefined)
  assert.equal(parseTarModeColumn('xrw-r--r-- 0'), undefined)

  assert.equal(stripPackEntryPrefix('package/index.js'), 'index.js')
  assert.equal(stripPackEntryPrefix('other/index.js'), 'other/index.js')

  assert.deepEqual(pairTarListings([], []), [])
  assert.equal(pairTarListings(['package/a.js'], []), undefined)
  assert.equal(
    pairTarListings(['package/a.js'], ['not-a-mode package/a.js']),
    undefined,
  )

  const paired = pairTarListings(
    ['package/index.js', 'raw.txt'],
    [
      '-rw-r--r-- 0 user group 10 Nov 29 00:00 package/index.js',
      '-rwxr-xr-x 0 user group 20 Nov 29 00:00 raw.txt',
    ],
  )
  assert.equal(paired?.length, 2)
  assert.equal(paired?.[0]?.mode, '-rw-r--r--')
  assert.equal(paired?.[0]?.path, 'index.js')
  assert.equal(paired?.[0]?.rawPath, 'package/index.js')
  assert.equal(paired?.[1]?.mode, '-rwxr-xr-x')
  assert.equal(paired?.[1]?.path, 'raw.txt')
  assert.equal(Object.getPrototypeOf(paired?.[0]), null)
})

test('readPackEntryBytes and readPackEntryText handle success, defaults, and errors', () => {
  resetMocks()

  mockState.spawnHandler = () => ({
    status: 0,
    stdout: Buffer.from('hello world', 'utf8'),
  })
  assert.equal(
    readPackEntryBytes('/tmp/a.tgz', 'package/a.txt')?.toString('utf8'),
    'hello world',
  )
  assert.equal(
    mockState.spawnCalls[0]?.options['maxBuffer'],
    PACK_ENTRY_SCAN_MAX_BYTES,
  )

  assert.equal(
    readPackEntryText('/tmp/a.tgz', 'package/a.txt', 1024),
    'hello world',
  )
  assert.equal(mockState.spawnCalls[1]?.options['maxBuffer'], 1024)

  mockState.spawnHandler = () => ({ status: 0, stdout: undefined })
  assert.deepEqual(
    readPackEntryBytes('/tmp/a.tgz', 'package/empty.txt'),
    Buffer.alloc(0),
  )

  mockState.spawnHandler = () => ({
    error: new Error('maxBuffer exceeded'),
    status: 1,
  })
  assert.equal(readPackEntryBytes('/tmp/a.tgz', 'package/big.bin'), undefined)
  assert.equal(readPackEntryText('/tmp/a.tgz', 'package/big.bin'), undefined)

  mockState.spawnHandler = () => ({ status: 2 })
  assert.equal(
    readPackEntryBytes('/tmp/a.tgz', 'package/missing.txt'),
    undefined,
  )
})

test('inspectPackedTarball inspects a real tarball end-to-end', t => {
  resetMocks()
  const { tarball } = createRealTarball(t)
  mockState.passthrough = true

  const inspection = inspectPackedTarball(tarball)
  assert.ok(inspection)
  assert.equal(inspection.tarball, tarball)
  assert.ok(inspection.entries.includes('package.json'))
  assert.ok(inspection.entries.includes('index.js'))
  assert.equal(inspection.packedManifest?.name, 'fixture-pkg')
  assert.deepEqual(inspection.packedScripts, { build: 'echo ok' })
  assert.equal(
    readPackEntryText(tarball, 'package/index.js'),
    'export const x = 1\n',
  )
})

test('inspectPackedTarball returns undefined on tar or manifest failures', () => {
  resetMocks()

  // 1. tar -tzf fails
  mockState.spawnHandler = () => ({ status: 1 })
  assert.equal(inspectPackedTarball('/tmp/bad.tgz'), undefined)

  // 2. tar -tvzf fails
  mockState.spawnHandler = (_cmd, args) => {
    if (args.includes('-tzf')) {
      return { status: 0, stdout: Buffer.from('package/package.json\n') }
    }
    return { error: new Error('tar verbose failed'), status: 1 }
  }
  assert.equal(inspectPackedTarball('/tmp/bad.tgz'), undefined)

  // 3. pairTarListings fails (length mismatch)
  mockState.spawnHandler = (_cmd, args) => {
    if (args.includes('-tzf')) {
      return { status: 0, stdout: Buffer.from('package/package.json\n') }
    }
    return { status: 0, stdout: Buffer.from('') }
  }
  assert.equal(inspectPackedTarball('/tmp/bad.tgz'), undefined)

  // 4. package/package.json extraction fails
  mockState.spawnHandler = (_cmd, args) => {
    if (args.includes('-tzf')) {
      return { status: 0, stdout: Buffer.from('package/package.json\n') }
    }
    if (args.includes('-tvzf')) {
      return {
        status: 0,
        stdout: Buffer.from(
          '-rw-r--r-- 0 u g 2 Nov 29 00:00 package/package.json\n',
        ),
      }
    }
    return { status: 1 }
  }
  assert.equal(inspectPackedTarball('/tmp/bad.tgz'), undefined)

  // 5. package/package.json is invalid JSON
  mockState.spawnHandler = (_cmd, args) => {
    if (args.includes('-tzf')) {
      return { status: 0, stdout: Buffer.from('package/package.json\n') }
    }
    if (args.includes('-tvzf')) {
      return {
        status: 0,
        stdout: Buffer.from(
          '-rw-r--r-- 0 u g 2 Nov 29 00:00 package/package.json\n',
        ),
      }
    }
    return { status: 0, stdout: Buffer.from('{bad json') }
  }
  assert.equal(inspectPackedTarball('/tmp/bad.tgz'), undefined)

  // 6. package/package.json parses to null -> packedScripts is undefined
  mockState.spawnHandler = (_cmd, args) => {
    if (args.includes('-tzf')) {
      return { status: 0, stdout: Buffer.from('package/package.json\n') }
    }
    if (args.includes('-tvzf')) {
      return {
        status: 0,
        stdout: Buffer.from(
          '-rw-r--r-- 0 u g 4 Nov 29 00:00 package/package.json\n',
        ),
      }
    }
    return { status: 0, stdout: Buffer.from('null') }
  }
  const nullManifestInspection = inspectPackedTarball('/tmp/null.tgz')
  assert.ok(nullManifestInspection)
  assert.equal(nullManifestInspection.packedManifest, null)
  assert.equal(nullManifestInspection.packedScripts, undefined)
})

test('packAndInspect resolves packed tarball from stdout or destination directory', t => {
  resetMocks()
  const { tarball: realTarball } = createRealTarball(t)
  const createdDirs: string[] = []
  t.after(() => {
    for (const dir of createdDirs) {
      rmSync(dir, { force: true, recursive: true })
    }
  })

  function trackDest(args: readonly string[]): string {
    const dest = args[args.indexOf('--pack-destination') + 1]!
    createdDirs.push(dest)
    return dest
  }

  // 1. pnpm pack fails
  mockState.spawnHandler = (_cmd, args) => {
    trackDest(args)
    return { status: 1 }
  }
  assert.equal(packAndInspect('/tmp/pkg'), undefined)

  // 2. pnpm pack prints tarball path on stdout
  mockState.spawnHandler = (cmd, args) => {
    if (cmd === 'pnpm') {
      trackDest(args)
      return { status: 0, stdout: `ignored line\n  ${realTarball}  \n` }
    }
    const { stdioString = true, ...rest } = {} as Record<string, unknown>
    void stdioString
    void rest
    return nodeSpawnSync(cmd, [...args], { encoding: undefined })
  }
  const fromPrinted = packAndInspect('/tmp/pkg')
  assert.ok(fromPrinted)
  assert.equal(fromPrinted.tarball, realTarball)
  assert.equal(fromPrinted.packedManifest?.name, 'fixture-pkg')

  // 3. pnpm pack prints nothing -> fallback scans dest for single .tgz
  mockState.spawnHandler = (cmd, args) => {
    if (cmd === 'pnpm') {
      const dest = trackDest(args)
      const copied = path.join(dest, 'pkg-1.0.0.tgz')
      writeFileSync(copied, 'placeholder')
      return { status: 0, stdout: '' }
    }
    if (args.includes('-tzf')) {
      return { status: 0, stdout: Buffer.from('package/package.json\n') }
    }
    if (args.includes('-tvzf')) {
      return {
        status: 0,
        stdout: Buffer.from(
          '-rw-r--r-- 0 u g 2 Nov 29 00:00 package/package.json\n',
        ),
      }
    }
    return { status: 0, stdout: Buffer.from('{"name":"from-dir"}') }
  }
  const fromDir = packAndInspect('/tmp/pkg')
  assert.ok(fromDir)
  assert.equal(fromDir.packedManifest?.name, 'from-dir')

  // 4. zero .tgz files in dest -> undefined
  mockState.spawnHandler = (_cmd, args) => {
    trackDest(args)
    return { status: 0, stdout: '/nonexistent/path.tgz\n' }
  }
  assert.equal(packAndInspect('/tmp/pkg'), undefined)

  // 5. multiple .tgz files in dest -> undefined
  mockState.spawnHandler = (_cmd, args) => {
    const dest = trackDest(args)
    writeFileSync(path.join(dest, 'a.tgz'), 'a')
    writeFileSync(path.join(dest, 'b.tgz'), 'b')
    return { status: 0, stdout: undefined }
  }
  assert.equal(packAndInspect('/tmp/pkg'), undefined)

  // 6. dest directory removed before scan -> readdirSync catch returns undefined
  mockState.spawnHandler = (_cmd, args) => {
    const dest = trackDest(args)
    rmSync(dest, { force: true, recursive: true })
    return { status: 0, stdout: '' }
  }
  assert.equal(packAndInspect('/tmp/pkg'), undefined)
})
