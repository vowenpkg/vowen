import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as LockstepWriteModule from '../../../../../.vowen/scripts/release/bump/lockstep-write.mts'
import type { NpmWorkspaceLayout } from '../../../../../.vowen/scripts/registry/npm/workspace.mts'
import { resolveNpmWorkspaceLayout } from '../../../../../.vowen/scripts/registry/npm/workspace.mts'

interface LockstepMockState {
  fails: string[]
  logs: string[]
  runInheritCalls: Array<{ args: string[]; cmd: string; cwd: string }>
  runInheritHandler: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<number>
}

const MOCK_KEY = Symbol.for('vowen.test.releaseBumpLockstepWriteMocks')
const mockState: LockstepMockState = {
  fails: [],
  logs: [],
  runInheritCalls: [],
  runInheritHandler: async () => 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (rel: string) =>
  pathToFileURL(fileURLToPath(new URL(rel, import.meta.url))).href

const LOCKSTEP_WRITE_URL = resolveUrl(
  '../../../../../.vowen/scripts/release/bump/lockstep-write.mts',
)
const SCRIPT_OUT_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/script-output.mts',
)
const SHARED_URL = resolveUrl(
  '../../../../../.vowen/scripts/registry/shared.mts',
)

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === LOCKSTEP_WRITE_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === SCRIPT_OUT_URL) {
        return { shortCircuit: true, url: 'mock:lockstep-script-output' }
      }
      if (resolved.url === SHARED_URL) {
        return { shortCircuit: true, url: 'mock:lockstep-shared' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:lockstep-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseBumpLockstepWriteMocks')]
          export function getScriptLogger() {
            return {
              info: msg => state.logs.push(msg),
              log: msg => state.logs.push(msg),
              warn: msg => state.logs.push(msg),
              error: msg => state.fails.push(msg),
              fail: msg => state.fails.push(msg),
              success: msg => state.logs.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:lockstep-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseBumpLockstepWriteMocks')]
          export async function runInherit(cmd, args, cwd) {
            state.runInheritCalls.push({ cmd, args: [...args], cwd })
            return await state.runInheritHandler(cmd, args, cwd)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { applyLockstepBump } = (await import(
  LOCKSTEP_WRITE_URL
)) as typeof LockstepWriteModule

function resetMocks(): void {
  mockState.fails = []
  mockState.logs = []
  mockState.runInheritCalls = []
  mockState.runInheritHandler = async () => 0
}

function writeJson(filePath: string, data: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

function createWorkspaceFixture(
  t: { after: (fn: () => void) => void },
  options: {
    pkgAVersion?: string
    pkgBVersion?: string
    rootVersion?: string | undefined
    withGenerator?: boolean
  } = {},
): { layout: NpmWorkspaceLayout; rootPath: string } {
  const rootPath = mkdtempSync(path.join(os.tmpdir(), 'vowen-lockstep-write-'))
  t.after(() => {
    try {
      chmodSync(path.join(rootPath, 'packages', 'b', 'package.json'), 0o644)
    } catch {
      // Ignore if missing
    }
    rmSync(rootPath, { recursive: true, force: true })
  })

  writeFileSync(
    path.join(rootPath, 'pnpm-workspace.yaml'),
    "packages:\n  - 'packages/*'\n",
    'utf8',
  )
  writeJson(path.join(rootPath, '.vowen', 'npm-workspace.json'), {
    schemaVersion: 1,
    mainPackage: '@scope/a',
  })
  writeJson(path.join(rootPath, 'package.json'), {
    name: 'workspace-root',
    private: true,
    ...(options.rootVersion ? { version: options.rootVersion } : {}),
  })
  writeJson(path.join(rootPath, 'packages', 'a', 'package.json'), {
    name: '@scope/a',
    version: options.pkgAVersion ?? '1.0.0',
    optionalDependencies: {
      '@scope/b': options.pkgBVersion ?? '1.0.0',
      external: '^1.0.0',
    },
  })
  writeJson(path.join(rootPath, 'packages', 'b', 'package.json'), {
    name: '@scope/b',
    version: options.pkgBVersion ?? '1.0.0',
  })
  if (options.withGenerator) {
    const genPath = path.join(
      rootPath,
      'packages',
      'a',
      'scripts',
      'make-npm-dirs.mts',
    )
    mkdirSync(path.dirname(genPath), { recursive: true })
    writeFileSync(genPath, '// stub generator\n', 'utf8')
  }

  return { layout: resolveNpmWorkspaceLayout(rootPath), rootPath }
}

describe('applyLockstepBump', () => {
  it('writes all member manifests, root package.json, deduplicated generators, and verifies lockstep', async t => {
    resetMocks()
    const { layout, rootPath } = createWorkspaceFixture(t, {
      rootVersion: '1.0.0',
      withGenerator: true,
    })

    const lockedManifest = path.join(rootPath, 'packages', 'b', 'package.json')
    chmodSync(lockedManifest, 0o444)

    // Duplicate generatorPath across packages to verify Set deduplication.
    const genPath = layout.packages.find(
      pkg => pkg.name === '@scope/a',
    )!.generatorPath!
    layout.packages.find(pkg => pkg.name === '@scope/b')!.generatorPath =
      genPath

    const written = await applyLockstepBump(layout, '1.2.0')

    assert.deepEqual(written, [
      'packages/a/package.json',
      'packages/b/package.json',
      'package.json',
    ])
    assert.equal(statSync(lockedManifest).mode & 0o777, 0o444)

    const rootPkg = JSON.parse(
      readFileSync(path.join(rootPath, 'package.json'), 'utf8'),
    ) as { version: string }
    const pkgA = JSON.parse(
      readFileSync(
        path.join(rootPath, 'packages', 'a', 'package.json'),
        'utf8',
      ),
    ) as {
      optionalDependencies: Record<string, string>
      version: string
    }
    const pkgB = JSON.parse(readFileSync(lockedManifest, 'utf8')) as {
      version: string
    }

    assert.equal(rootPkg.version, '1.2.0')
    assert.equal(pkgA.version, '1.2.0')
    assert.equal(pkgA.optionalDependencies['@scope/b'], '1.2.0')
    assert.equal(pkgA.optionalDependencies['external'], '^1.0.0')
    assert.equal(pkgB.version, '1.2.0')

    assert.equal(mockState.runInheritCalls.length, 1)
    assert.deepEqual(mockState.runInheritCalls[0], {
      cmd: process.execPath,
      args: [genPath],
      cwd: rootPath,
    })
    assert.equal(mockState.logs.length, 1)
    assert.match(
      mockState.logs[0]!,
      /\[bump\] regenerating platform packages: node packages\/a\/scripts\/make-npm-dirs\.mts/,
    )
    assert.deepEqual(mockState.fails, [])
  })

  it('skips root package.json when versionSource is not root and handles zero-write no-op', async t => {
    resetMocks()
    const { layout, rootPath } = createWorkspaceFixture(t, {
      pkgAVersion: '2.0.0',
      pkgBVersion: '2.0.0',
      rootVersion: undefined,
      withGenerator: false,
    })

    const written = await applyLockstepBump(layout, '2.0.0')

    assert.deepEqual(written, [])
    assert.deepEqual(mockState.runInheritCalls, [])
    assert.deepEqual(mockState.fails, [])
    const rootPkg = JSON.parse(
      readFileSync(path.join(rootPath, 'package.json'), 'utf8'),
    ) as { version?: string }
    assert.equal(rootPkg.version, undefined)
  })

  it('fails loud and returns undefined when a platform-package generator exits non-zero', async t => {
    resetMocks()
    const { layout } = createWorkspaceFixture(t, {
      rootVersion: undefined,
      withGenerator: true,
    })
    mockState.runInheritHandler = async () => 2

    const written = await applyLockstepBump(layout, '1.3.0')

    assert.equal(written, undefined)
    assert.equal(mockState.fails.length, 1)
    assert.match(
      mockState.fails[0]!,
      /\[bump\] the platform-package generator exited 2\./,
    )
    assert.match(mockState.fails[0]!, /manifests at 1\.3\.0\./)
  })

  it('fails loud and returns undefined when post-generator lockstep check detects drift', async t => {
    resetMocks()
    const { layout, rootPath } = createWorkspaceFixture(t, {
      rootVersion: '1.0.0',
      withGenerator: true,
    })
    mockState.runInheritHandler = async () => {
      // Simulate a generator that writes a stale version into a member manifest.
      writeJson(path.join(rootPath, 'packages', 'b', 'package.json'), {
        name: '@scope/b',
        version: '0.9.0',
      })
      return 0
    }

    const written = await applyLockstepBump(layout, '1.4.0')

    assert.equal(written, undefined)
    assert.equal(mockState.fails.length, 1)
    assert.match(
      mockState.fails[0]!,
      /\[bump\] version lockstep is broken AFTER the platform-package generator ran:/,
    )
    assert.match(
      mockState.fails[0]!,
      /packages\/b\/package\.json: version 0\.9\.0 != 1\.4\.0/,
    )
  })
})
