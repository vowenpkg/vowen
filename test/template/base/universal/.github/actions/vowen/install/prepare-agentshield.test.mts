import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as PrepareAgentShieldModule from '../../../../../../../../template/base/universal/.github/actions/vowen/install/prepare-agentshield.mts'

type SpawnResult = {
  error?: Error
  status: number | null
  stderr: string
  stdout: string
}

type TrustedResult = {
  binPath: string | undefined
  env: NodeJS.ProcessEnv
  searchPath: string
  trusted: boolean
  unsafeEntries: string[]
}

const SPAWN_MOCK_KEY = Symbol.for('vowen.test.prepareAgentshieldSpawnMock')
const TRUSTED_MOCK_KEY = Symbol.for('vowen.test.prepareAgentshieldTrustedMock')

type MockState = {
  spawn: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => SpawnResult
  trusted: (command: string, options?: Record<string, unknown>) => TrustedResult
}

const defaultSpawn: MockState['spawn'] = () => ({
  status: 0,
  stderr: '',
  stdout: '--json --pack-destination\n',
})
const defaultTrusted: MockState['trusted'] = () => ({
  binPath: undefined,
  env: {},
  searchPath: '',
  trusted: false,
  unsafeEntries: [],
})

;(globalThis as Record<PropertyKey, unknown>)[SPAWN_MOCK_KEY] = defaultSpawn
;(globalThis as Record<PropertyKey, unknown>)[TRUSTED_MOCK_KEY] = defaultTrusted

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:prepare-agentshield-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function spawnSyncSanitized(command, args, options) {
            return globalThis[Symbol.for('vowen.test.prepareAgentshieldSpawnMock')](command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:prepare-agentshield-executable-path') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function resolveTrustedExecutable(command, options) {
            return globalThis[Symbol.for('vowen.test.prepareAgentshieldTrustedMock')](command, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/template/base/universal/.github/actions/vowen/install/prepare-agentshield.mts',
      )
    ) {
      if (specifier.endsWith('/child-process.mts')) {
        return {
          shortCircuit: true,
          url: 'mock:prepare-agentshield-child-process',
        }
      }
      if (specifier.endsWith('/executable-path.mts')) {
        return {
          shortCircuit: true,
          url: 'mock:prepare-agentshield-executable-path',
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const moduleUrl = new URL(
  '../../../../../../../../template/base/universal/.github/actions/vowen/install/prepare-agentshield.mts',
  import.meta.url,
)
const modulePath = fileURLToPath(moduleUrl)
const mod = (await import(moduleUrl.href)) as typeof PrepareAgentShieldModule

function sriFor(
  algo: 'sha256' | 'sha384' | 'sha512',
  data: Uint8Array | string,
): string {
  return `${algo}-${crypto.createHash(algo).update(data).digest('base64')}`
}

function makeCatalog(
  version: string,
  integrity: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    tools: {
      agentshield: {
        integrity,
        origin: 'npm',
        purl: `pkg:npm/ecc-agentshield@${version}`,
        version,
        ...overrides,
      },
    },
  }
}

describe('resolveAgentShieldPin', () => {
  it('accepts valid release and prerelease npm pins', () => {
    const integrity = sriFor('sha512', 'payload')
    assert.deepEqual(
      mod.resolveAgentShieldPin(makeCatalog('1.2.3-rc.1', integrity)),
      { integrity, version: '1.2.3-rc.1' },
    )
  })

  it('rejects missing, non-npm, mismatched, or malformed pins', () => {
    const integrity = sriFor('sha256', 'payload')
    assert.throws(
      () => mod.resolveAgentShieldPin(undefined),
      /exact ecc-agentshield npm package pin/,
    )
    assert.throws(
      () =>
        mod.resolveAgentShieldPin({
          tools: { agentshield: { purl: 123 } },
        }),
      /exact ecc-agentshield npm package pin/,
    )
    assert.throws(
      () =>
        mod.resolveAgentShieldPin({
          tools: { agentshield: { purl: 'pkg:npm/other@1.0.0' } },
        }),
      /exact ecc-agentshield npm package pin/,
    )
    assert.throws(
      () =>
        mod.resolveAgentShieldPin(
          makeCatalog('1.0.0', integrity, { version: '2.0.0' }),
        ),
      /version and npm origin must match/,
    )
    assert.throws(
      () =>
        mod.resolveAgentShieldPin(
          makeCatalog('1.0.0', integrity, { origin: 'github' }),
        ),
      /version and npm origin must match/,
    )
    assert.throws(
      () =>
        mod.resolveAgentShieldPin(
          makeCatalog('1.0.0', integrity, { integrity: 42 }),
        ),
      /SRI integrity pin/,
    )
    assert.throws(
      () => mod.resolveAgentShieldPin(makeCatalog('1.0.0', 'md5-abc=')),
      /SRI integrity pin/,
    )
  })
})

describe('agentShieldIntegrityMatches', () => {
  it('verifies sha256, sha384, sha512 and rejects malformed or mismatched digests', () => {
    const bytes = Buffer.from('agentshield-archive-bytes')
    for (const algo of ['sha256', 'sha384', 'sha512'] as const) {
      assert.equal(
        mod.agentShieldIntegrityMatches(bytes, sriFor(algo, bytes)),
        true,
      )
      assert.equal(
        mod.agentShieldIntegrityMatches(
          Buffer.from('wrong-bytes'),
          sriFor(algo, bytes),
        ),
        false,
      )
    }
    assert.equal(mod.agentShieldIntegrityMatches(bytes, 'bad-sri'), false)
    const validSha256 = sriFor('sha256', bytes)
    assert.equal(
      mod.agentShieldIntegrityMatches(bytes, `${validSha256}==`),
      false,
    )
  })
})

describe('verifyNpmInstallerFloor', () => {
  it('validates pack options and ignore-scripts enforcement', () => {
    assert.equal(
      mod.verifyNpmInstallerFloor({
        run: args => {
          if (args[0] === 'pack') {
            return {
              status: 0,
              stderr: '',
              stdout: 'Usage: npm pack [--json] [--pack-destination]',
            }
          }
          return { status: 0, stderr: '', stdout: 'true\n' }
        },
      }),
      true,
    )

    assert.throws(
      () =>
        mod.verifyNpmInstallerFloor({
          run: () => ({
            error: new Error('spawn error'),
            status: null,
            stderr: '',
            stdout: '',
          }),
        }),
      /spawn error/,
    )
    assert.throws(
      () =>
        mod.verifyNpmInstallerFloor({
          run: () => ({ status: 1, stderr: 'bad pack', stdout: '' }),
        }),
      /npm pack help failed: bad pack/,
    )
    assert.throws(
      () =>
        mod.verifyNpmInstallerFloor({
          run: () => ({ status: 0, stderr: '', stdout: '--pack-destination' }),
        }),
      /missing --json/,
    )
    assert.throws(
      () =>
        mod.verifyNpmInstallerFloor({
          run: () => ({ status: 0, stderr: '', stdout: '--json' }),
        }),
      /missing --pack-destination/,
    )
    assert.throws(
      () =>
        mod.verifyNpmInstallerFloor({
          run: args =>
            args[0] === 'pack'
              ? { status: 0, stderr: '', stdout: '--json --pack-destination' }
              : {
                  error: new Error('config error'),
                  status: null,
                  stderr: '',
                  stdout: '',
                },
        }),
      /config error/,
    )
    assert.throws(
      () =>
        mod.verifyNpmInstallerFloor({
          run: args =>
            args[0] === 'pack'
              ? { status: 0, stderr: '', stdout: '--json --pack-destination' }
              : { status: 0, stderr: '', stdout: 'false\n' },
        }),
      /ignore-scripts is not enforced/,
    )
    assert.throws(
      () =>
        mod.verifyNpmInstallerFloor({
          run: args =>
            args[0] === 'pack'
              ? { status: 0, stderr: '', stdout: '--json --pack-destination' }
              : { status: 1, stderr: 'err', stdout: 'true' },
        }),
      /ignore-scripts is not enforced/,
    )
  })

  it('exercises default runNpm on non-win32 and win32 via mocked child-process and executable-path', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'prepare-agentshield-npm-'))
    t.after(() => {
      rmSync(dir, { force: true, recursive: true })
      ;(globalThis as Record<PropertyKey, unknown>)[SPAWN_MOCK_KEY] =
        defaultSpawn
      ;(globalThis as Record<PropertyKey, unknown>)[TRUSTED_MOCK_KEY] =
        defaultTrusted
    })

    const calls: Array<{ command: string; args: readonly string[] }> = []
    ;(globalThis as Record<PropertyKey, unknown>)[SPAWN_MOCK_KEY] = (
      command: string,
      args: readonly string[],
    ) => {
      calls.push({ args, command })
      if (args.includes('pack')) {
        return {
          status: 0,
          stderr: '',
          stdout: '--json --pack-destination',
        }
      }
      return { status: 0, stderr: '', stdout: 'true\n' }
    }

    const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(
      process,
      'platform',
    )
    t.after(() => {
      if (originalPlatformDescriptor) {
        Object.defineProperty(process, 'platform', originalPlatformDescriptor)
      }
    })

    Object.defineProperty(process, 'platform', {
      configurable: true,
      value: 'linux',
    })
    assert.equal(mod.verifyNpmInstallerFloor(), true)
    assert.equal(calls[0]?.command, 'npm')

    Object.defineProperty(process, 'platform', {
      configurable: true,
      value: 'win32',
    })
    ;(globalThis as Record<PropertyKey, unknown>)[TRUSTED_MOCK_KEY] = () => ({
      binPath: undefined,
      env: {},
      searchPath: '',
      trusted: false,
      unsafeEntries: [],
    })
    assert.throws(
      () => mod.verifyNpmInstallerFloor(),
      /npm was not found on a trusted PATH entry/,
    )

    const fakeNpmBin = path.join(dir, 'node', 'npm.cmd')
    mkdirSync(path.dirname(fakeNpmBin), { recursive: true })
    ;(globalThis as Record<PropertyKey, unknown>)[TRUSTED_MOCK_KEY] = () => ({
      binPath: fakeNpmBin,
      env: {},
      searchPath: path.dirname(fakeNpmBin),
      trusted: true,
      unsafeEntries: [],
    })
    assert.throws(
      () => mod.verifyNpmInstallerFloor(),
      /npm CLI was not found beside/,
    )

    const npmCli = path.join(
      path.dirname(fakeNpmBin),
      'node_modules',
      'npm',
      'bin',
      'npm-cli.js',
    )
    mkdirSync(path.dirname(npmCli), { recursive: true })
    writeFileSync(npmCli, '// mock npm-cli\n')

    calls.length = 0
    assert.equal(mod.verifyNpmInstallerFloor(), true)
    assert.equal(calls[0]?.command, process.execPath)
    assert.equal(calls[0]?.args[0], npmCli)
  })
})

describe('prepareAgentShieldPackage', () => {
  it('prepares, caches, replaces corrupt cache, and validates pack output', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'prepare-agentshield-pkg-'))
    t.after(() => {
      rmSync(dir, { force: true, recursive: true })
      ;(globalThis as Record<PropertyKey, unknown>)[SPAWN_MOCK_KEY] =
        defaultSpawn
    })

    const payload = Buffer.from('valid-tarball-payload')
    const integrity = sriFor('sha512', payload)
    const catalog = makeCatalog('1.5.0', integrity)

    let packCalls = 0
    const first = mod.prepareAgentShieldPackage({
      cacheRoot: dir,
      catalog,
      pack: (_spec, destination) => {
        packCalls += 1
        const tgz = path.join(destination, 'ecc-agentshield-1.5.0.tgz')
        writeFileSync(tgz, payload)
        return tgz
      },
    })
    assert.equal(packCalls, 1)
    assert.equal(statSync(first.tarball).mode & 0o777, 0o400)

    const cached = mod.prepareAgentShieldPackage({
      cacheRoot: dir,
      catalog,
      pack: () => {
        throw new Error('pack should not run on cache hit')
      },
    })
    assert.equal(cached.tarball, first.tarball)

    rmSync(first.tarball, { force: true })
    writeFileSync(first.tarball, Buffer.from('corrupt-bytes'))
    const replaced = mod.prepareAgentShieldPackage({
      cacheRoot: dir,
      catalog,
      pack: (_spec, destination) => {
        packCalls += 1
        const tgz = path.join(destination, 'ecc-agentshield-1.5.0.tgz')
        writeFileSync(tgz, payload)
        return tgz
      },
    })
    assert.equal(packCalls, 2)
    assert.equal(replaced.tarball, first.tarball)

    assert.throws(
      () =>
        mod.prepareAgentShieldPackage({
          cacheRoot: dir,
          catalog: makeCatalog('1.5.1', integrity),
          pack: () => path.join(dir, 'outside.tgz'),
        }),
      /tarball outside the Vowen cache/,
    )

    assert.throws(
      () =>
        mod.prepareAgentShieldPackage({
          cacheRoot: dir,
          catalog: makeCatalog('1.5.2', integrity),
          pack: (_spec, destination) => {
            const tgz = path.join(destination, 'ecc-agentshield-1.5.2.tgz')
            writeFileSync(tgz, Buffer.from('wrong-content'))
            return tgz
          },
        }),
      /tarball integrity mismatch/,
    )

    const symlinkCache = path.join(dir, 'symlink-cache')
    const symlinkCatalog = makeCatalog('1.5.3', integrity)
    const key = crypto
      .createHash('sha256')
      .update(`1.5.3\0${integrity}`)
      .digest('hex')
    const realTarget = path.join(dir, 'real-target')
    mkdirSync(symlinkCache, { recursive: true })
    mkdirSync(realTarget, { recursive: true })
    symlinkSync(realTarget, path.join(symlinkCache, key))
    assert.throws(
      () =>
        mod.prepareAgentShieldPackage({
          cacheRoot: symlinkCache,
          catalog: symlinkCatalog,
        }),
      /not a private directory/,
    )
  })

  it('exercises default runNpmPack success and failure branches', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'prepare-agentshield-pack-'))
    t.after(() => {
      rmSync(dir, { force: true, recursive: true })
      ;(globalThis as Record<PropertyKey, unknown>)[SPAWN_MOCK_KEY] =
        defaultSpawn
    })

    const payload = Buffer.from('packed-tarball-content')
    const integrity = sriFor('sha256', payload)
    const catalog = makeCatalog('2.0.0', integrity)

    ;(globalThis as Record<PropertyKey, unknown>)[SPAWN_MOCK_KEY] = () => ({
      error: new Error('pack spawn err'),
      status: null,
      stderr: '',
      stdout: '',
    })
    assert.throws(
      () => mod.prepareAgentShieldPackage({ cacheRoot: dir, catalog }),
      /pack spawn err/,
    )

    ;(globalThis as Record<PropertyKey, unknown>)[SPAWN_MOCK_KEY] = () => ({
      status: 1,
      stderr: 'pack stderr error',
      stdout: '',
    })
    assert.throws(
      () => mod.prepareAgentShieldPackage({ cacheRoot: dir, catalog }),
      /npm pack failed for ecc-agentshield@2\.0\.0: pack stderr error/,
    )

    ;(globalThis as Record<PropertyKey, unknown>)[SPAWN_MOCK_KEY] = () => ({
      status: 1,
      stderr: '',
      stdout: 'pack stdout error',
    })
    assert.throws(
      () => mod.prepareAgentShieldPackage({ cacheRoot: dir, catalog }),
      /npm pack failed for ecc-agentshield@2\.0\.0: pack stdout error/,
    )

    ;(globalThis as Record<PropertyKey, unknown>)[SPAWN_MOCK_KEY] = () => ({
      status: 0,
      stderr: '',
      stdout: 'not-json',
    })
    assert.throws(
      () => mod.prepareAgentShieldPackage({ cacheRoot: dir, catalog }),
      /npm pack returned invalid JSON/,
    )

    for (const stdout of [
      '{}',
      '[{"filename": "../escape.tgz"}]',
      '[{"filename": "bad.zip"}]',
    ]) {
      ;(globalThis as Record<PropertyKey, unknown>)[SPAWN_MOCK_KEY] = () => ({
        status: 0,
        stderr: '',
        stdout,
      })
      assert.throws(
        () => mod.prepareAgentShieldPackage({ cacheRoot: dir, catalog }),
        /invalid tarball name/,
      )
    }

    ;(globalThis as Record<PropertyKey, unknown>)[SPAWN_MOCK_KEY] = (
      _command: string,
      args: readonly string[],
    ) => {
      const destIndex = args.indexOf('--pack-destination')
      const destination = args[destIndex + 1]!
      const filename = 'ecc-agentshield-2.0.0.tgz'
      writeFileSync(path.join(destination, filename), payload)
      return {
        status: 0,
        stderr: '',
        stdout: JSON.stringify([{ filename }]),
      }
    }
    const prepared = mod.prepareAgentShieldPackage({ cacheRoot: dir, catalog })
    assert.equal(prepared.version, '2.0.0')
    assert.equal(readFileSync(prepared.tarball).equals(payload), true)
  })
})

describe('prepare-agentshield CLI entrypoint', () => {
  it('runs main successfully and handles usage, GITHUB_ENV, line-break, and non-Error failures', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'prepare-agentshield-cli-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const payload = Buffer.from('cli-tarball-bytes')
    const integrity = sriFor('sha512', payload)
    const catalogPath = path.join(dir, 'external-tools.json')
    writeFileSync(catalogPath, JSON.stringify(makeCatalog('3.0.0', integrity)))

    const hookSource = `
      import { writeFileSync } from 'node:fs'
      import { registerHooks } from 'node:module'
      import path from 'node:path'

      const payload = Buffer.from(${JSON.stringify(payload.toString('utf8'))})

      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (context.parentURL?.endsWith('/prepare-agentshield.mjs') && specifier.endsWith('/child-process.mts')) {
            return { shortCircuit: true, url: 'mock:cli-child-process' }
          }
          return nextResolve(specifier, context)
        },
        load(url, context, nextLoad) {
          if (url === 'mock:cli-child-process') {
            return {
              format: 'module',
              shortCircuit: true,
              source: \`
                import { writeFileSync } from 'node:fs'
                import path from 'node:path'
                export function spawnSyncSanitized(_cmd, args) {
                  if (process.env.VOWEN_THROW_NON_ERROR === '1') {
                    throw 'non-error-cli-throw'
                  }
                  if (args[0] === 'pack' && args[1] === '--help') {
                    return { status: 0, stderr: '', stdout: '--json --pack-destination' }
                  }
                  if (args[0] === 'config') {
                    return { status: 0, stderr: '', stdout: 'true\\\\n' }
                  }
                  const dest = args[args.indexOf('--pack-destination') + 1]
                  const filename = 'ecc-agentshield-3.0.0.tgz'
                  writeFileSync(path.join(dest, filename), Buffer.from(${JSON.stringify(payload.toString('utf8'))}))
                  return { status: 0, stderr: '', stdout: JSON.stringify([{ filename }]) }
                }
              \`,
            }
          }
          return nextLoad(url, context)
        },
      })
    `
    const hookDataUrl = `data:text/javascript;base64,${Buffer.from(hookSource, 'utf8').toString('base64')}`

    const homeDir = path.join(dir, 'home')
    const envFile = path.join(dir, 'github-env.txt')
    mkdirSync(homeDir, { recursive: true })
    writeFileSync(envFile, '')

    const okRes = spawnSync(
      process.execPath,
      ['--import', hookDataUrl, modulePath, catalogPath],
      {
        encoding: 'utf8',
        env: {
          GITHUB_ENV: envFile,
          HOME: homeDir,
          PATH: process.env['PATH'] ?? '',
        },
      },
    )
    assert.equal(okRes.status, 0)
    assert.match(okRes.stdout, /AgentShield tarball verified: .* \(3\.0\.0\)/)
    const writtenEnv = readFileSync(envFile, 'utf8')
    assert.match(
      writtenEnv,
      /VOWEN_TOOL_AGENTSHIELD_TARBALL=.*ecc-agentshield-3\.0\.0\.tgz\nVOWEN_TOOL_AGENTSHIELD_VERSION=3\.0\.0\n/,
    )

    const missingUsage = spawnSync(
      process.execPath,
      ['--import', hookDataUrl, modulePath],
      {
        encoding: 'utf8',
        env: { HOME: homeDir, PATH: process.env['PATH'] ?? '' },
      },
    )
    assert.equal(missingUsage.status, 1)
    assert.match(missingUsage.stderr, /Usage: prepare-agentshield\.mjs/)

    const missingEnv = spawnSync(
      process.execPath,
      ['--import', hookDataUrl, modulePath, catalogPath],
      {
        encoding: 'utf8',
        env: { HOME: homeDir, PATH: process.env['PATH'] ?? '' },
      },
    )
    assert.equal(missingEnv.status, 1)
    assert.match(missingEnv.stderr, /GITHUB_ENV is not set/)

    const lbHomeDir = path.join(dir, 'home\nnewline')
    mkdirSync(lbHomeDir, { recursive: true })
    const lineBreakRes = spawnSync(
      process.execPath,
      ['--import', hookDataUrl, modulePath, catalogPath],
      {
        encoding: 'utf8',
        env: {
          GITHUB_ENV: envFile,
          HOME: lbHomeDir,
          PATH: process.env['PATH'] ?? '',
        },
      },
    )
    assert.equal(lineBreakRes.status, 1)
    assert.match(
      lineBreakRes.stderr,
      /AgentShield tarball path contains a line break/,
    )

    const nonErrorRes = spawnSync(
      process.execPath,
      ['--import', hookDataUrl, modulePath, catalogPath],
      {
        encoding: 'utf8',
        env: {
          GITHUB_ENV: envFile,
          HOME: homeDir,
          PATH: process.env['PATH'] ?? '',
          VOWEN_THROW_NON_ERROR: '1',
        },
      },
    )
    assert.equal(nonErrorRes.status, 1)
    assert.match(nonErrorRes.stderr, /non-error-cli-throw/)

    const asLib = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `process.argv[1] = ${JSON.stringify(path.join(dir, 'other.mjs'))}; await import(${JSON.stringify(pathToFileURL(modulePath).href)});`,
      ],
      { encoding: 'utf8' },
    )
    assert.equal(asLib.status, 0)
    assert.equal(asLib.stdout, '')
  })
})
