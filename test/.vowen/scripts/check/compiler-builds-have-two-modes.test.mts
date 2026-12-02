import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-compiler-modes-'))

const MOCK_KEY = Symbol.for('vowen.test.compilerBuildModesMocks')
const mockState = {
  gitResult: {
    status: 0,
    stdout: '',
  } as { status: number | null; stdout: string | Buffer },
  repoRoot: tmpRoot,
  runMainCalls: [] as Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:compiler-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.compilerBuildModesMocks')].repoRoot`,
      }
    }
    if (url === 'mock:compiler-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.compilerBuildModesMocks')]
          export function gitSync() { return state.gitResult }
        `,
      }
    }
    if (url === 'mock:compiler-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:compiler-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.compilerBuildModesMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/compiler-builds-have-two-modes.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:compiler-paths' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:compiler-git' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:compiler-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:compiler-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { compilerBuildModeGaps, main } =
  await import('../../../../.vowen/scripts/check/compiler-builds-have-two-modes.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

describe('compiler-builds-have-two-modes', () => {
  it('registers entrypoint with runMain when invoked as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.fn, main)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
  })

  it('returns no gaps when the project has no compiler build', () => {
    assert.deepEqual(
      compilerBuildModeGaps(['package.json', 'src/index.mts'], {
        scripts: { build: 'tsc' },
      }),
      [],
    )
    assert.deepEqual(compilerBuildModeGaps(['src/index.mts'], {}), [])
  })

  it('validates dev/prod modes when compiler files exist without explicit build entries', () => {
    assert.deepEqual(compilerBuildModeGaps(['Cargo.toml'], {}), [
      'Native compilation requires development and production commands.',
    ])
    assert.deepEqual(
      compilerBuildModeGaps(['crates/core/Cargo.toml'], {
        scripts: { build: 'cargo build', 'build:prod': '   ' },
      }),
      ['Native compilation requires development and production commands.'],
    )
    assert.deepEqual(
      compilerBuildModeGaps(['CMakeLists.txt'], {
        scripts: {
          build: 'cmake --build out',
          'build:prod': 'cmake --build out',
        },
      }),
      ['Development and production commands must select distinct modes.'],
    )
    assert.deepEqual(
      compilerBuildModeGaps(['go.mod'], {
        scripts: {
          build: 'go build ./...',
          'build:prod': 'go build -ldflags="-s -w" ./...',
        },
      }),
      [],
    )
  })

  it('validates explicit compiler build entries and optional :debug scripts', () => {
    assert.deepEqual(
      compilerBuildModeGaps(['package.json'], {
        scripts: {
          'build:native': 'cargo build',
          'build:native:prod': 'cargo build --release',
          'build:native:debug': 'cargo build --features debug',
          'build:perry': 'perry build',
          'build:perry:prod': 'perry build --release',
        },
      }),
      [],
    )

    assert.deepEqual(
      compilerBuildModeGaps(['package.json'], {
        scripts: {
          'build:native': 123,
          'build:native:prod': 'cargo build --release',
          'build:native:debug': '   ',
        },
      }),
      [
        'Native compilation requires development and production commands.',
        'Debug development commands must be nonempty.',
      ],
    )

    assert.deepEqual(
      compilerBuildModeGaps(['package.json'], {
        scripts: {
          'build:native': 'cargo build',
          'build:native:prod': 'cargo build --release',
          'build:native:debug': 'cargo build',
        },
      }),
      ['Debug development commands must select debug extras.'],
    )

    assert.deepEqual(
      compilerBuildModeGaps(['package.json'], {
        scripts: {
          'build:perry': 'perry build --dev',
          'build:perry:prod': 'perry build --release',
          'build:perry:debug': 'perry build --release',
        },
      }),
      ['Debug development commands must select debug extras.'],
    )
  })

  it('throws in main() when git ls-files fails', () => {
    mockState.gitResult = { status: 1, stdout: '' }
    assert.throws(() => main(), /Compiler build audit failed/)
  })

  it('returns early in main() when package.json is not tracked', () => {
    mockState.gitResult = { status: 0, stdout: 'src/index.mts\0Cargo.toml\0' }
    assert.doesNotThrow(() => main())
  })

  it('passes in main() when tracked package.json has valid two-mode scripts', t => {
    const pkgPath = path.join(tmpRoot, 'package.json')
    t.after(() => rmSync(pkgPath, { force: true }))
    writeFileSync(
      pkgPath,
      JSON.stringify({
        scripts: {
          'build:native': 'cargo build',
          'build:native:prod': 'cargo build --release',
        },
      }),
      'utf8',
    )
    mockState.gitResult = {
      status: 0,
      stdout: Buffer.from('package.json\0Cargo.toml\0'),
    }
    assert.doesNotThrow(() => main())
  })

  it('throws in main() when tracked package.json has incomplete build modes', t => {
    const pkgPath = path.join(tmpRoot, 'package.json')
    t.after(() => rmSync(pkgPath, { force: true }))
    writeFileSync(
      pkgPath,
      JSON.stringify({
        scripts: {
          'build:native': 'cargo build',
        },
      }),
      'utf8',
    )
    mockState.gitResult = {
      status: 0,
      stdout: 'package.json\0',
    }
    assert.throws(() => main(), /Compiler build modes are incomplete/)
  })
})
