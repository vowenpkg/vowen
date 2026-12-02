import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface RestoreCall {
  archivePath: string
  method: string
  paths: readonly string[]
  workingDirectory: string
  options: { tempDirectory?: string }
}

interface TarArchiveMockState {
  restoreCalls: RestoreCall[]
  restoreHandler: (
    archivePath: string,
    method: string,
    paths: readonly string[],
    workingDirectory: string,
    options: { tempDirectory?: string },
  ) => Promise<void>
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{
    code: number | null
    signal: null
    stdout: string
    stderr: string
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.tarArchiveMocks')
const mockState: TarArchiveMockState = {
  restoreCalls: [],
  restoreHandler: async () => {},
  spawnCalls: [],
  spawnHandler: async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:tar-archive-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.tarArchiveMocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:tar-archive-restore') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.tarArchiveMocks')]
          export function restoreValidatedCacheArchive(
            archivePath,
            method,
            paths,
            workingDirectory,
            options,
          ) {
            state.restoreCalls.push({
              archivePath,
              method,
              paths,
              workingDirectory,
              options,
            })
            return state.restoreHandler(
              archivePath,
              method,
              paths,
              workingDirectory,
              options,
            )
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/cache/tar-archive.mts')) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:tar-archive-child-process' }
      }
      if (specifier === './archive/restore.mts') {
        return { shortCircuit: true, url: 'mock:tar-archive-restore' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  TAR_MANIFEST_FILENAME,
  buildTarCreateArgs,
  buildTarExtractArgs,
  cacheArchiveFileName,
  cacheWorkingDirectory,
  createCacheArchive,
  createCacheScratchDirectory,
  detectCompressionMethod,
  extractCacheArchive,
  removeArchiveQuietly,
  resolveTarCommand,
  runZstdVersionProbe,
  tarCompressionCreateArgs,
  tarCompressionExtractArgs,
  tarPlatformArgs,
  toTarManifestPaths,
  windowsGnuTarPath,
} = await import('../../../../.vowen/scripts/cache/tar-archive.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.restoreCalls.length = 0
  mockState.restoreHandler = async () => {}
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  })
}

async function withEnv<T>(
  overrides: Record<string, string | undefined>,
  fn: () => T | Promise<T>,
): Promise<T> {
  const previous = new Map<string, string | undefined>()
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key])
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  try {
    return await fn()
  } finally {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  }
}

test('cacheWorkingDirectory returns GITHUB_WORKSPACE and throws when missing or empty', async () => {
  assert.equal(
    cacheWorkingDirectory({ GITHUB_WORKSPACE: '/work/repo' }),
    '/work/repo',
  )
  assert.throws(
    () => cacheWorkingDirectory({}),
    /cache working directory is missing/,
  )
  assert.throws(
    () => cacheWorkingDirectory({ GITHUB_WORKSPACE: '' }),
    /cache working directory is missing/,
  )
  await withEnv({ GITHUB_WORKSPACE: '/work/from-process' }, () => {
    assert.equal(cacheWorkingDirectory(), '/work/from-process')
  })
})

test('cacheArchiveFileName maps compression methods to upstream filenames', () => {
  assert.equal(cacheArchiveFileName('gzip'), 'cache.tgz')
  assert.equal(cacheArchiveFileName('zstd-without-long'), 'cache.tzst')
})

test('runZstdVersionProbe and detectCompressionMethod probe zstd with gzip fallback', async () => {
  resetMocks()
  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stdout: 'v1.5.5\n',
    stderr: 'extra',
  })
  assert.equal(await runZstdVersionProbe(), 'v1.5.5\nextra')
  assert.equal(mockState.spawnCalls.length, 1)
  assert.deepEqual(mockState.spawnCalls[0], {
    command: 'zstd',
    args: ['--quiet', '--version'],
    options: {},
  })

  // Default probe uses runZstdVersionProbe
  assert.equal(await detectCompressionMethod(), 'zstd-without-long')

  // Explicit probe variants
  assert.equal(
    await detectCompressionMethod(async () => 'zstd 1.5.6'),
    'zstd-without-long',
  )
  assert.equal(await detectCompressionMethod(async () => '   \n'), 'gzip')
  assert.equal(
    await detectCompressionMethod(async () => {
      throw new Error('ENOENT')
    }),
    'gzip',
  )
})

test('windowsGnuTarPath and resolveTarCommand resolve platform-specific GNU tar', async t => {
  assert.equal(
    windowsGnuTarPath({}),
    'C:\\Program Files\\Git\\usr\\bin\\tar.exe',
  )
  assert.equal(
    windowsGnuTarPath({ PROGRAMFILES: 'D:\\Programs' }),
    'D:\\Programs\\Git\\usr\\bin\\tar.exe',
  )
  await withEnv({ PROGRAMFILES: 'E:\\PF' }, () => {
    assert.equal(windowsGnuTarPath(), 'E:\\PF\\Git\\usr\\bin\\tar.exe')
  })

  assert.equal(resolveTarCommand('darwin'), 'gtar')
  assert.equal(resolveTarCommand('linux'), 'tar')
  assert.equal(
    resolveTarCommand(),
    process.platform === 'darwin' ? 'gtar' : 'tar',
  )

  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'tar-archive-win-'))
  t.after(() => rmSync(tempDir, { recursive: true, force: true }))

  assert.throws(
    () => resolveTarCommand('win32', { PROGRAMFILES: tempDir }),
    /GNU tar is missing on this Windows runner/,
  )

  const gnuTar = windowsGnuTarPath({ PROGRAMFILES: tempDir })
  mkdirSync(path.dirname(gnuTar), { recursive: true })
  writeFileSync(gnuTar, '')
  assert.equal(resolveTarCommand('win32', { PROGRAMFILES: tempDir }), gnuTar)
})

test('tar platform and compression argument builders match upstream GNU tar argv', () => {
  assert.deepEqual(tarPlatformArgs('win32'), ['--force-local'])
  assert.deepEqual(tarPlatformArgs('darwin'), ['--delay-directory-restore'])
  assert.deepEqual(tarPlatformArgs('linux'), [])

  assert.deepEqual(tarCompressionCreateArgs('gzip'), ['-z'])
  assert.deepEqual(tarCompressionCreateArgs('zstd-without-long', 'win32'), [
    '--use-compress-program',
    'zstd -T0',
  ])
  assert.deepEqual(tarCompressionCreateArgs('zstd-without-long', 'linux'), [
    '--use-compress-program',
    'zstdmt',
  ])
  assert.deepEqual(
    tarCompressionCreateArgs('zstd-without-long'),
    process.platform === 'win32'
      ? ['--use-compress-program', 'zstd -T0']
      : ['--use-compress-program', 'zstdmt'],
  )

  assert.deepEqual(tarCompressionExtractArgs('gzip'), ['-z'])
  assert.deepEqual(tarCompressionExtractArgs('zstd-without-long', 'win32'), [
    '--use-compress-program',
    'zstd -d',
  ])
  assert.deepEqual(tarCompressionExtractArgs('zstd-without-long', 'linux'), [
    '--use-compress-program',
    'unzstd',
  ])
  assert.deepEqual(
    tarCompressionExtractArgs('zstd-without-long'),
    process.platform === 'win32'
      ? ['--use-compress-program', 'zstd -d']
      : ['--use-compress-program', 'unzstd'],
  )

  assert.deepEqual(buildTarCreateArgs('gzip', '/work/repo', 'linux'), [
    '--posix',
    '-cf',
    'cache.tgz',
    '--exclude',
    'cache.tgz',
    '-P',
    '-C',
    '/work/repo',
    '--files-from',
    TAR_MANIFEST_FILENAME,
    '-z',
  ])
  assert.deepEqual(
    buildTarCreateArgs('zstd-without-long', '/work/repo', 'darwin'),
    [
      '--posix',
      '-cf',
      'cache.tzst',
      '--exclude',
      'cache.tzst',
      '-P',
      '-C',
      '/work/repo',
      '--files-from',
      TAR_MANIFEST_FILENAME,
      '--delay-directory-restore',
      '--use-compress-program',
      'zstdmt',
    ],
  )
  assert.equal(buildTarCreateArgs('gzip', '/work/repo')[0], '--posix')

  assert.deepEqual(
    buildTarExtractArgs('gzip', '/tmp/cache.tgz', '/work/repo', 'win32'),
    ['-xf', '/tmp/cache.tgz', '-P', '-C', '/work/repo', '--force-local', '-z'],
  )
  assert.deepEqual(
    buildTarExtractArgs(
      'zstd-without-long',
      '/tmp/cache.tzst',
      '/work/repo',
      'linux',
    ),
    [
      '-xf',
      '/tmp/cache.tzst',
      '-P',
      '-C',
      '/work/repo',
      '--use-compress-program',
      'unzstd',
    ],
  )
  assert.equal(
    buildTarExtractArgs('gzip', '/tmp/cache.tgz', '/work/repo')[0],
    '-xf',
  )
})

test('toTarManifestPaths relativizes against workingDirectory using forward slashes', () => {
  const workDir = path.join('/workspace', 'project')
  assert.deepEqual(
    toTarManifestPaths(
      [
        workDir,
        path.join(workDir, 'node_modules'),
        path.join(workDir, 'a', 'b', 'c.txt'),
      ],
      workDir,
    ),
    ['.', 'node_modules', 'a/b/c.txt'],
  )
})

test('createCacheScratchDirectory and removeArchiveQuietly manage temp directories safely', async t => {
  const runnerTemp = mkdtempSync(path.join(os.tmpdir(), 'runner-temp-'))
  t.after(() => rmSync(runnerTemp, { recursive: true, force: true }))

  const scratch = createCacheScratchDirectory({ RUNNER_TEMP: runnerTemp })
  assert.ok(scratch.startsWith(path.join(runnerTemp, 'vowen-cache')))
  assert.equal(existsSync(scratch), true)

  const archiveFile = path.join(scratch, 'cache.tgz')
  writeFileSync(archiveFile, 'bytes')
  removeArchiveQuietly(archiveFile)
  assert.equal(existsSync(archiveFile), false)

  // Cleanup errors (e.g., outside allowed tmp roots) are swallowed quietly
  assert.doesNotThrow(() =>
    removeArchiveQuietly('/nonexistent-vowen-outside-tmp-root/cache.tgz'),
  )

  await withEnv({ RUNNER_TEMP: undefined }, () => {
    const fallbackScratch = createCacheScratchDirectory()
    t.after(() => rmSync(fallbackScratch, { recursive: true, force: true }))
    assert.ok(fallbackScratch.startsWith(path.join(os.tmpdir(), 'vowen-cache')))
    assert.equal(existsSync(fallbackScratch), true)
  })
})

test('extractCacheArchive delegates to restoreValidatedCacheArchive and wraps errors', async () => {
  resetMocks()
  await extractCacheArchive('/tmp/cache.tgz', 'gzip', ['/work/node_modules'], {
    workingDirectory: '/work',
    tempDirectory: '/tmp/custom',
  })
  assert.deepEqual(mockState.restoreCalls, [
    {
      archivePath: '/tmp/cache.tgz',
      method: 'gzip',
      paths: ['/work/node_modules'],
      workingDirectory: '/work',
      options: { tempDirectory: '/tmp/custom' },
    },
  ])

  // Falls back to GITHUB_WORKSPACE and RUNNER_TEMP, then os.tmpdir()
  resetMocks()
  await withEnv(
    { GITHUB_WORKSPACE: '/env/work', RUNNER_TEMP: '/env/temp' },
    async () => {
      await extractCacheArchive('/tmp/cache.tzst', 'zstd-without-long', [
        '/env/work/dist',
      ])
    },
  )
  assert.deepEqual(mockState.restoreCalls[0], {
    archivePath: '/tmp/cache.tzst',
    method: 'zstd-without-long',
    paths: ['/env/work/dist'],
    workingDirectory: '/env/work',
    options: { tempDirectory: '/env/temp' },
  })

  resetMocks()
  await withEnv(
    { GITHUB_WORKSPACE: '/env/work', RUNNER_TEMP: undefined },
    async () => {
      await extractCacheArchive('/tmp/cache.tgz', 'gzip', ['/env/work/dist'])
    },
  )
  assert.equal(mockState.restoreCalls[0]?.options.tempDirectory, os.tmpdir())

  // Wraps restoration failure
  resetMocks()
  mockState.restoreHandler = async () => {
    throw new Error('corrupt tar header')
  }
  await assert.rejects(
    () =>
      extractCacheArchive('/tmp/bad.tgz', 'gzip', ['/work/dist'], {
        workingDirectory: '/work',
        tempDirectory: '/tmp',
      }),
    /Extracting the cache archive failed\. Where: \/tmp\/bad\.tgz\. Saw: corrupt tar header/,
  )
})

test('createCacheArchive validates paths, writes manifest, runs tar, and reports size or failure', async t => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'create-archive-'))
  t.after(() => rmSync(tempRoot, { recursive: true, force: true }))

  const workspace = path.join(tempRoot, 'workspace')
  const runnerTemp = path.join(tempRoot, 'runner-temp')
  mkdirSync(path.join(workspace, 'dist'), { recursive: true })
  mkdirSync(runnerTemp, { recursive: true })
  writeFileSync(path.join(workspace, 'dist', 'out.js'), 'console.log(1)\n')

  await withEnv(
    { GITHUB_WORKSPACE: workspace, RUNNER_TEMP: runnerTemp },
    async () => {
      // Zero existing paths throws loudly
      await assert.rejects(
        () =>
          createCacheArchive(
            [
              path.join(workspace, 'missing-a'),
              path.join(workspace, 'missing-b'),
            ],
            'gzip',
          ),
        /None of the cache paths exist on disk/,
      )

      // Mixed existing/missing paths writes manifest for existing only
      resetMocks()
      mockState.spawnHandler = async (_command, _args, options) => {
        const cwd = String(options['cwd'])
        writeFileSync(path.join(cwd, 'cache.tgz'), Buffer.from('0123456789'))
        return { code: 0, signal: null, stdout: '', stderr: '' }
      }
      const created = await createCacheArchive(
        [path.join(workspace, 'missing'), path.join(workspace, 'dist')],
        'gzip',
      )
      assert.equal(created.sizeBytes, 10)
      assert.equal(path.basename(created.archivePath), 'cache.tgz')
      const manifest = readFileSync(
        path.join(path.dirname(created.archivePath), TAR_MANIFEST_FILENAME),
        'utf8',
      )
      assert.equal(manifest, 'dist')
      assert.equal(mockState.spawnCalls.length, 1)
      assert.equal(mockState.spawnCalls[0]?.command, resolveTarCommand())

      // Spawn error is wrapped with context
      resetMocks()
      mockState.spawnHandler = async () => {
        throw new Error('tar exited with code 2')
      }
      await assert.rejects(
        () =>
          createCacheArchive(
            [path.join(workspace, 'dist')],
            'zstd-without-long',
          ),
        /Creating the cache archive failed\..*Saw: tar exited with code 2/,
      )
    },
  )
})
