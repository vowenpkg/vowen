import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it, mock } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface ScriptPathsMockState {
  debugs: Array<[string, string]>
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const initRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-script-paths-init-'))

const MOCK_KEY = Symbol.for('vowen.test.scriptPathsResolve')
const state: ScriptPathsMockState = {
  debugs: [],
  isMain: true,
  repoRoot: initRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/script-paths-resolve.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:spr-paths' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:spr-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:spr-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:spr-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:spr-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.scriptPathsResolve')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:spr-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.scriptPathsResolve')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:spr-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.scriptPathsResolve')].isMain
          }
        `,
      }
    }
    if (url === 'mock:spr-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.scriptPathsResolve')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  expectedDomainScriptName,
  extractNodeScriptPath,
  findWorkspacePackageDirs,
  isDeclaredBuildArtifact,
  main,
  scanRepo,
  scanScriptMap,
} = await import('../../../../.vowen/scripts/check/script-paths-resolve.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-spr-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(filePath: string, content = ''): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

function captureStderr(fn: () => Promise<void>): Promise<string> {
  let stderr = ''
  const errMock = mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array) => {
      stderr += String(chunk)
      return true
    },
  )
  return fn().then(
    () => {
      errMock.mock.restore()
      return stderr
    },
    error => {
      errMock.mock.restore()
      throw error
    },
  )
}

describe('script-paths-resolve', () => {
  const originalArgv = process.argv
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.argv = originalArgv
    process.exitCode = originalExitCode
    state.debugs = []
    state.setRepoRoot?.(initRoot)
  })

  after(() => {
    rmSync(initRoot, { recursive: true, force: true })
  })

  it('wires main entrypoint via runMain when executed as main module', async t => {
    assert.equal(state.runMainCalls.length, 1)
    const entry = state.runMainCalls[0]!
    assert.equal(entry.meta.json, 'result')
    assert.match(entry.meta.help, /--quiet/)

    const root = makeTempDir(t)
    writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: {} }))
    state.setRepoRoot?.(root)
    process.argv = ['node', 'script.mts', '--quiet']
    await entry.fn()
    assert.equal(state.debugs.length, 0)
  })

  it('extractNodeScriptPath parses local node invocations and skips non-local commands', () => {
    assert.equal(
      extractNodeScriptPath('node scripts/foo.mts'),
      'scripts/foo.mts',
    )
    assert.equal(
      extractNodeScriptPath(
        'NODE_ENV=test DEBUG=1 node --experimental-strip-types scripts/foo.cts --bar',
      ),
      'scripts/foo.cts',
    )
    assert.equal(extractNodeScriptPath('node dist/index.mjs'), 'dist/index.mjs')
    assert.equal(extractNodeScriptPath('node dist/index.cjs'), 'dist/index.cjs')
    assert.equal(extractNodeScriptPath('node dist/index.js'), 'dist/index.js')

    assert.equal(extractNodeScriptPath(''), undefined)
    assert.equal(extractNodeScriptPath('FOO=1 BAR=2'), undefined)
    assert.equal(extractNodeScriptPath('oxfmt --check .'), undefined)
    assert.equal(extractNodeScriptPath('node -e "console.log(1)"'), undefined)
    assert.equal(
      extractNodeScriptPath('node --eval "console.log(1)"'),
      undefined,
    )
    assert.equal(extractNodeScriptPath('node --version'), undefined)
    assert.equal(extractNodeScriptPath('node scripts/<name>.mts'), undefined)
    assert.equal(extractNodeScriptPath('node scripts/foo>.mts'), undefined)
    assert.equal(extractNodeScriptPath('node test/*.test.mts'), undefined)
    assert.equal(extractNodeScriptPath('node scripts/foo?.mts'), undefined)
    assert.equal(extractNodeScriptPath('node scripts/[a].mts'), undefined)
    assert.equal(extractNodeScriptPath('node scripts/{a,b}.mts'), undefined)
    assert.equal(extractNodeScriptPath('node scripts/foo.ts'), undefined)
    assert.equal(extractNodeScriptPath('node my-bin'), undefined)
  })

  it('expectedDomainScriptName flags legacy :run and -run domain entrypoints', () => {
    assert.equal(expectedDomainScriptName('lint', 'oxlint .'), undefined)
    assert.equal(
      expectedDomainScriptName(
        'check:run',
        'NODE_ENV=test node scripts/vowen/check/run.mts',
      ),
      undefined,
    )
    assert.equal(
      expectedDomainScriptName(
        'check:run',
        'node scripts/vowen/check/run.mts --all',
      ),
      undefined,
    )
    assert.equal(
      expectedDomainScriptName('other:run', 'node scripts/repo/other/bar.mts'),
      undefined,
    )
    assert.equal(
      expectedDomainScriptName(
        'build:app:run',
        'node scripts/vowen/build/app/run.mts',
      ),
      'build:app',
    )
    assert.equal(
      expectedDomainScriptName(
        'build:app-run',
        'node scripts/repo/build/app/run.mts',
      ),
      'build:app',
    )
    assert.equal(
      expectedDomainScriptName(
        'build:app',
        'node scripts/repo/build/app/run.mts',
      ),
      undefined,
    )
  })

  it('isDeclaredBuildArtifact validates build script, containment, symlinks, and main/bin targets', t => {
    const root = makeTempDir(t)

    assert.equal(isDeclaredBuildArtifact(root, 'dist/cli.mjs'), false)
    assert.equal(
      isDeclaredBuildArtifact(root, 'dist/cli.mjs', {
        manifest: { main: 'dist/cli.mjs', scripts: {} },
      }),
      false,
    )
    assert.equal(
      isDeclaredBuildArtifact(root, 'dist/cli.mjs', {
        manifest: { main: 'dist/cli.mjs', scripts: { build: '   ' } },
      }),
      false,
    )
    assert.equal(
      isDeclaredBuildArtifact(root, '../outside.mjs', {
        manifest: { main: '../outside.mjs', scripts: { build: 'tsgo' } },
      }),
      false,
    )

    // Nested non-existent ancestor walks up to root and stays contained.
    assert.equal(
      isDeclaredBuildArtifact(root, './dist/nested/cli.mjs', {
        manifest: {
          main: 'dist/nested/cli.mjs',
          scripts: { build: 'tsgo' },
        },
      }),
      true,
    )
    assert.equal(
      isDeclaredBuildArtifact(root, 'bin/tool.mjs', {
        manifest: {
          bin: 'bin/tool.mjs',
          scripts: { build: 'tsgo' },
        },
      }),
      true,
    )
    assert.equal(
      isDeclaredBuildArtifact(root, 'bin/other.mjs', {
        manifest: {
          bin: { other: './bin/other.mjs' },
          scripts: { build: 'tsgo' },
        },
      }),
      true,
    )
    assert.equal(
      isDeclaredBuildArtifact(root, 'bin/unlisted.mjs', {
        manifest: {
          bin: { other: './bin/other.mjs' },
          scripts: { build: 'tsgo' },
        },
      }),
      false,
    )

    // Symlink pointing outside packageRoot must fail containment.
    const outside = makeTempDir(t)
    symlinkSync(outside, path.join(root, 'linked-out'))
    assert.equal(
      isDeclaredBuildArtifact(root, 'linked-out/cli.mjs', {
        manifest: {
          main: 'linked-out/cli.mjs',
          scripts: { build: 'tsgo' },
        },
      }),
      false,
    )
  })

  it('scanScriptMap handles non-string values, existing files, build artifacts, domain renames, and conditional hooks', t => {
    const root = makeTempDir(t)
    writeFile(path.join(root, 'scripts/ok.mts'), '// ok\n')
    writeFile(path.join(root, 'scripts/vowen/docs/check/run.mts'), '// ok\n')

    const scripts = {
      binTool: 'oxfmt --check .',
      nonString: 42 as unknown as string,
      ok: 'node scripts/ok.mts',
      missing: 'node scripts/missing.mts',
      built: 'node dist/cli.mjs',
      conditional: 'node scripts/conditional.mts',
      conditionalMiss: 'node scripts/conditional-miss.mts',
      'docs:check': 'node scripts/vowen/docs/check/run.mts',
      'docs:check:run': 'node scripts/vowen/docs/check/run.mts',
    }

    const hits = scanScriptMap(scripts, root, 'package.json', {
      manifest: {
        bin: 'dist/cli.mjs',
        scripts: { ...scripts, build: 'rolldown' },
      },
      conditionalScriptSourceExists: scriptPath =>
        scriptPath === 'scripts/conditional.mts',
    })

    assert.deepEqual(hits, [
      {
        source: 'package.json',
        key: 'missing',
        scriptPath: 'scripts/missing.mts',
      },
      {
        source: 'package.json',
        key: 'conditionalMiss',
        scriptPath: 'scripts/conditional-miss.mts',
      },
      {
        source: 'package.json',
        key: 'docs:check:run',
        scriptPath: 'scripts/vowen/docs/check/run.mts',
        expectedName: 'docs:check',
      },
    ])
  })

  it('findWorkspacePackageDirs handles missing, unreadable, empty, and populated pnpm-workspace.yaml', t => {
    const missingRoot = makeTempDir(t)
    assert.deepEqual(findWorkspacePackageDirs(missingRoot), [])

    const dirYamlRoot = makeTempDir(t)
    mkdirSync(path.join(dirYamlRoot, 'pnpm-workspace.yaml'))
    assert.deepEqual(findWorkspacePackageDirs(dirYamlRoot), [])

    const emptyRoot = makeTempDir(t)
    writeFile(path.join(emptyRoot, 'pnpm-workspace.yaml'), 'catalog:\n')
    assert.deepEqual(findWorkspacePackageDirs(emptyRoot), [])

    const monoRoot = makeTempDir(t)
    writeFile(
      path.join(monoRoot, 'pnpm-workspace.yaml'),
      ['packages:', "  - 'packages/*/'", "  - '!packages/excluded'", ''].join(
        '\n',
      ),
    )
    writeFile(path.join(monoRoot, 'packages/beta/package.json'), '{}')
    writeFile(path.join(monoRoot, 'packages/alpha/package.json'), '{}')
    writeFile(
      path.join(monoRoot, 'packages/alpha/node_modules/nested/package.json'),
      '{}',
    )
    assert.deepEqual(findWorkspacePackageDirs(monoRoot), [
      'packages/alpha',
      'packages/beta',
    ])
  })

  it('scanRepo scans root, workspace members, and canonical manifest', async t => {
    // Missing package.json & missing manifest.mts
    const emptyRoot = makeTempDir(t)
    assert.deepEqual(await scanRepo(emptyRoot), [])

    // Malformed package.json & manifest.mts without CANONICAL_SCRIPT_BODIES
    const malformedRoot = makeTempDir(t)
    writeFile(path.join(malformedRoot, 'package.json'), '{bad json')
    writeFile(
      path.join(malformedRoot, 'scripts/repo/commit-sync/manifest.mts'),
      'export const NOT_BODIES = 1\n',
    )
    assert.deepEqual(await scanRepo(malformedRoot), [])

    // Full repo with root scripts, workspace member scripts, and canonical manifest
    const fullRoot = makeTempDir(t)
    writeFile(path.join(fullRoot, 'scripts/root-ok.mts'), '// ok\n')
    writeFile(
      path.join(fullRoot, 'package.json'),
      JSON.stringify({
        scripts: {
          ok: 'node scripts/root-ok.mts',
          bad: 'node scripts/root-missing.mts',
        },
      }),
    )
    writeFile(
      path.join(fullRoot, 'pnpm-workspace.yaml'),
      "packages:\n  - 'packages/*'\n",
    )
    writeFile(path.join(fullRoot, 'packages/one/scripts/build.mts'), '// ok\n')
    writeFile(
      path.join(fullRoot, 'packages/one/package.json'),
      JSON.stringify({
        scripts: {
          build: 'node scripts/build.mts',
          broken: 'node scripts/nope.mts',
        },
      }),
    )
    // Workspace member directory without scripts field
    writeFile(
      path.join(fullRoot, 'packages/two/package.json'),
      JSON.stringify({ name: 'two' }),
    )
    writeFile(path.join(fullRoot, 'scripts/cond-ok.mts'), '// ok\n')
    writeFile(
      path.join(fullRoot, 'scripts/repo/commit-sync/manifest.mts'),
      [
        'export const CANONICAL_SCRIPT_BODIES = {',
        "  rootOk: 'node scripts/root-ok.mts',",
        "  condOk: 'node scripts/cond-src.mts',",
        "  canonBad: 'node scripts/canon-missing.mts',",
        '}',
        'export function conditionalScriptSourceExists(scriptPath) {',
        "  return scriptPath === 'scripts/cond-src.mts'",
        '}',
        '',
      ].join('\n'),
    )

    const hits = await scanRepo(fullRoot)
    assert.deepEqual(hits, [
      {
        source: 'package.json',
        key: 'bad',
        scriptPath: 'scripts/root-missing.mts',
      },
      {
        source: 'packages/one/package.json',
        key: 'broken',
        scriptPath: 'scripts/nope.mts',
      },
      {
        source: 'CANONICAL_SCRIPT_BODIES',
        key: 'canonBad',
        scriptPath: 'scripts/canon-missing.mts',
      },
    ])
  })

  it('main logs debug on clean repo and exits non-zero with diagnostics on hits', async t => {
    const cleanRoot = makeTempDir(t)
    writeFile(path.join(cleanRoot, 'scripts/ok.mts'), '// ok\n')
    writeFile(
      path.join(cleanRoot, 'package.json'),
      JSON.stringify({ scripts: { ok: 'node scripts/ok.mts' } }),
    )
    state.setRepoRoot?.(cleanRoot)

    process.argv = ['node', 'script.mts']
    await main()
    assert.equal(process.exitCode, originalExitCode)
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        '[check-script-paths-resolve] every package.json script path resolves.',
      ],
    ])

    state.debugs = []
    process.argv = ['node', 'script.mts', '--quiet']
    await main()
    assert.equal(state.debugs.length, 0)

    const badRoot = makeTempDir(t)
    writeFile(
      path.join(badRoot, 'package.json'),
      JSON.stringify({
        scripts: {
          broken: 'node scripts/missing.mts',
          'lint:all:run': 'node scripts/vowen/lint/all/run.mts',
        },
      }),
    )
    state.setRepoRoot?.(badRoot)
    process.argv = ['node', 'script.mts']

    const stderr = await captureStderr(() => main())
    assert.equal(process.exitCode, 1)
    assert.match(
      stderr,
      /\[check-script-paths-resolve\] invalid package scripts:/,
    )
    assert.match(
      stderr,
      /package\.json: "broken" references missing scripts\/missing\.mts\./,
    )
    assert.match(
      stderr,
      /package\.json: rename "lint:all:run" to "lint:all"; run\.mts is the default entrypoint\./,
    )
    assert.match(stderr, /Fix the command name or source path/)
  })
})
