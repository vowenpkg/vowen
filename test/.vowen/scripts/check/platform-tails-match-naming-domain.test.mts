import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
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
import test, { after, afterEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface PlatformTailsMockState {
  isMain: boolean
  loggerCalls: Array<{ level: string; message: string }>
  repoRoot: string
  runMainCalls: Array<{ fn: () => void; meta: ScriptMeta }>
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/platform-tails-match-naming-domain.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const REAL_REPO_ROOT = path.resolve(import.meta.dirname, '../../../../')
const MOCK_SYMBOL = Symbol.for(
  'vowen.test.platformTailsMatchNamingDomain.mocks',
)

const initialTmpRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-platform-tails-init-'),
)

const state: PlatformTailsMockState = {
  isMain: true,
  loggerCalls: [],
  repoRoot: initialTmpRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const FS_MOCK_URL = inlineModule(`
import * as realFs from 'node:fs'
import path from 'node:path'
const state = globalThis[Symbol.for('vowen.test.platformTailsMatchNamingDomain.mocks')]
const realRoot = ${JSON.stringify(REAL_REPO_ROOT)}
function remap(targetPath) {
  const abs = path.resolve(String(targetPath))
  if (abs === realRoot || abs.startsWith(realRoot + path.sep)) {
    const rel = abs.slice(realRoot.length).replace(/^[/\\\\]/, '')
    return path.join(state.repoRoot, rel)
  }
  return abs
}
export function existsSync(targetPath) {
  return realFs.existsSync(remap(targetPath))
}
export function readdirSync(targetPath, options) {
  return realFs.readdirSync(remap(targetPath), options)
}
export function readFileSync(targetPath, encoding) {
  return realFs.readFileSync(remap(targetPath), encoding)
}
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.platformTailsMatchNamingDomain.mocks')]
export function getScriptLogger() {
  return {
    info(message) { state.loggerCalls.push({ level: 'info', message: String(message) }) },
    log(message) { state.loggerCalls.push({ level: 'log', message: String(message) }) },
    warn(message) { state.loggerCalls.push({ level: 'warn', message: String(message) }) },
    error(message) { state.loggerCalls.push({ level: 'error', message: String(message) }) },
    fail(message) { state.loggerCalls.push({ level: 'fail', message: String(message) }) },
  }
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.platformTailsMatchNamingDomain.mocks')]
export function isMainModule() {
  return state.isMain
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.platformTailsMatchNamingDomain.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: FS_MOCK_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
  rmSync(initialTmpRoot, { force: true, recursive: true })
})

const mod =
  await import('../../../../.vowen/scripts/check/platform-tails-match-naming-domain.mts')

const originalExitCode = process.exitCode

afterEach(() => {
  state.loggerCalls = []
  state.repoRoot = initialTmpRoot
  process.exitCode = originalExitCode
})

function createTempRepo(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-platform-tails-repo-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function writeManifest(
  repoRoot: string,
  relDir: string,
  manifest: Record<string, unknown>,
): string {
  const dir = path.join(repoRoot, 'packages', relDir)
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'package.json')
  writeFileSync(file, JSON.stringify(manifest, null, 2))
  return file
}

test('collectManifestPaths walks packages/, skips excluded dirs, non-manifests, and dangling symlinks', t => {
  const repo = createTempRepo(t)
  assert.deepEqual(mod.collectManifestPaths(repo), [])

  const goodA = writeManifest(repo, 'scope/a', { name: 'a' })
  const goodB = writeManifest(repo, 'b', { name: 'b' })
  writeManifest(repo, 'node_modules/ignored', { name: 'ignored' })
  writeManifest(repo, 'upstream/ignored', { name: 'ignored' })
  writeManifest(repo, '.hidden/ignored', { name: 'ignored' })
  writeFileSync(path.join(repo, 'packages', 'README.md'), '# docs\n')
  symlinkSync('missing-target', path.join(repo, 'packages', 'dangling-link'))

  const found = mod.collectManifestPaths(repo).toSorted()
  assert.deepEqual(found, [goodB, goodA].toSorted())
})

test('classifyDomain identifies cli, napi, and out-of-scope manifests', () => {
  assert.equal(mod.classifyDomain({ bin: 'bin/cli.js' }), 'cli')
  assert.equal(mod.classifyDomain({ bin: ['bin/cli.js'] }), 'cli')
  assert.equal(mod.classifyDomain({ bin: { cli: 'bin/cli.js', n: 1 } }), 'cli')
  assert.equal(mod.classifyDomain({ bin: {} }), undefined)
  assert.equal(mod.classifyDomain({ bin: 123 }), undefined)
  assert.equal(mod.classifyDomain({ main: 'index.node' }), 'napi')
  assert.equal(
    mod.classifyDomain({ files: ['README.md', 'dist/addon.node'] }),
    'napi',
  )
  assert.equal(
    mod.classifyDomain({ files: ['dist/index.js'], main: null }),
    undefined,
  )
})

test('parseDottedTarget parses valid targets, ignores plain names, and rejects subpaths or bundles', () => {
  assert.equal(mod.parseDottedTarget('plain-linux-x64'), undefined)
  assert.equal(mod.parseDottedTarget('@scope/plain'), undefined)
  assert.deepEqual(mod.parseDottedTarget('@scope/tool.exe.linux-x64'), {
    tail: 'linux-x64',
    target: 'exe',
  })
  assert.deepEqual(mod.parseDottedTarget('tool.exe'), {
    tail: '',
    target: 'exe',
  })
  assert.deepEqual(mod.parseDottedTarget('tool.rs.node.darwin-arm64'), {
    tail: 'darwin-arm64',
    target: 'node',
  })
  assert.deepEqual(mod.parseDottedTarget('tool.wasm'), {
    tail: '',
    target: 'wasm',
  })
  assert.throws(
    () => mod.parseDottedTarget('@scope/tool.exe.linux-x64/bin'),
    /entry subpath or name a toolchain bundle/,
  )
  assert.throws(() => mod.parseDottedTarget('tool.bundle'), /toolchain bundle/)
})

test('checkManifest validates dotted .wasm, .node, .exe, and invalid artifact identities', () => {
  assert.deepEqual(mod.checkManifest('packages/a/package.json', {}), [])
  assert.deepEqual(
    mod.checkManifest('packages/a/package.json', { name: 42 }),
    [],
  )

  // Invalid dotted identity errors caught in checkManifest
  const subpathErr = mod.checkManifest('packages/sub/package.json', {
    name: '@scope/tool.exe.linux-x64/bin',
  })
  assert.equal(subpathErr.length, 1)
  assert.match(subpathErr[0]!.saw, /entry subpath/)

  const wasmTailErr = mod.checkManifest('packages/w/package.json', {
    name: 'tool.wasm.linux-x64',
  })
  assert.equal(wasmTailErr.length, 1)
  assert.match(wasmTailErr[0]!.saw, /wasm is platformless/)

  const nodeBadTail = mod.checkManifest('packages/n/package.json', {
    name: 'tool.node.linux-x64',
  })
  assert.equal(nodeBadTail.length, 1)
  assert.match(nodeBadTail[0]!.saw, /not a napi-rs target/)

  const exeBadTail = mod.checkManifest('packages/e/package.json', {
    name: 'tool.exe.linux-x64-gnu',
  })
  assert.equal(exeBadTail.length, 1)
  assert.match(exeBadTail[0]!.saw, /not a pack-app triplet/)

  // .wasm checks
  assert.deepEqual(
    mod.checkManifest('packages/wasm-ok/package.json', {
      files: ['tool.wasm'],
      name: 'tool.wasm',
    }),
    [],
  )
  const wasmBin = mod.checkManifest('packages/wasm-bin/package.json', {
    bin: 'bin/tool',
    name: 'tool.wasm',
  })
  assert.equal(wasmBin.length, 1)
  assert.match(wasmBin[0]!.saw, /ships a bin payload/)

  const wasmNode = mod.checkManifest('packages/wasm-node/package.json', {
    main: 'addon.node',
    name: 'tool.wasm',
  })
  assert.equal(wasmNode.length, 1)
  assert.match(wasmNode[0]!.saw, /ships a \.node payload/)

  // Base/family packages with no tail are out of scope
  assert.deepEqual(
    mod.checkManifest('packages/base-exe/package.json', {
      bin: 'bin/exe',
      name: '@pnpm/exe',
    }),
    [],
  )
  assert.deepEqual(
    mod.checkManifest('packages/base-node/package.json', {
      main: 'index.js',
      name: 'acorn.rs.node',
    }),
    [],
  )

  // .node checks
  assert.deepEqual(
    mod.checkManifest('packages/node-ok/package.json', {
      cpu: ['x64'],
      main: 'index.node',
      name: 'tool.node.linux-x64-gnu',
      os: ['linux'],
    }),
    [],
  )
  assert.deepEqual(
    mod.checkManifest('packages/node-wasi/package.json', {
      cpu: ['wasm32'],
      main: 'index.node',
      name: 'tool.node.wasm32-wasi',
      os: ['wasi'],
    }),
    [],
  )
  const nodeWithBin = mod.checkManifest('packages/node-bin/package.json', {
    bin: 'bin/cli',
    cpu: ['arm64'],
    name: 'tool.node.darwin-arm64',
    os: ['darwin'],
  })
  assert.equal(nodeWithBin.length, 1)
  assert.match(nodeWithBin[0]!.saw, /ships a bin payload/)

  const nodeEngineMismatch = mod.checkManifest(
    'packages/node-mismatch/package.json',
    {
      cpu: ['arm64'],
      main: 'index.node',
      name: 'tool.node.linux-x64-gnu',
      os: ['darwin'],
    },
  )
  assert.equal(nodeEngineMismatch.length, 2)
  assert.match(nodeEngineMismatch[0]!.saw, /os field/)
  assert.match(nodeEngineMismatch[1]!.saw, /cpu field/)

  // .exe checks
  assert.deepEqual(
    mod.checkManifest('packages/exe-ok/package.json', {
      bin: 'bin/tool',
      cpu: ['arm64'],
      name: 'tool.exe.darwin-arm64',
      os: ['darwin'],
    }),
    [],
  )
  const exeWithNode = mod.checkManifest('packages/exe-node/package.json', {
    main: 'addon.node',
    name: 'tool.exe.win32-x64',
  })
  assert.equal(exeWithNode.length, 1)
  assert.match(exeWithNode[0]!.saw, /ships a \.node payload/)

  const exeEngineMismatch = mod.checkManifest(
    'packages/exe-mismatch/package.json',
    {
      bin: 'bin/tool',
      cpu: ['x64'],
      name: 'tool.exe.win32-arm64',
      os: ['linux'],
    },
  )
  assert.equal(exeEngineMismatch.length, 2)
  assert.match(exeEngineMismatch[0]!.saw, /os field/)
  assert.match(exeEngineMismatch[1]!.saw, /cpu field/)
})

test('checkManifest validates legacy hyphen-only tails and requires dotted kind axis', () => {
  // No domain or no platform suffix -> []
  assert.deepEqual(
    mod.checkManifest('packages/plain/package.json', {
      name: 'tool-linux-x64',
    }),
    [],
  )
  assert.deepEqual(
    mod.checkManifest('packages/cli-plain/package.json', {
      bin: 'bin/cli',
      name: 'tool',
    }),
    [],
  )

  // CLI with napi suffix -> domain violation
  const cliNapi = mod.checkManifest('packages/cli-napi/package.json', {
    bin: 'bin/cli',
    name: 'tool-linux-x64-gnu',
  })
  assert.equal(cliNapi.length, 1)
  assert.match(cliNapi[0]!.saw, /carries a napi-domain suffix/)

  // CLI with pack-app suffix + mismatched engine -> engine findings
  const cliEngine = mod.checkManifest('packages/cli-engine/package.json', {
    bin: 'bin/cli',
    cpu: ['arm64'],
    name: 'tool-linux-x64',
    os: ['darwin'],
  })
  assert.equal(cliEngine.length, 2)
  assert.match(cliEngine[0]!.saw, /os field/)
  assert.match(cliEngine[1]!.saw, /cpu field/)

  // CLI with pack-app suffix + valid engine -> missing dotted kind axis
  const cliNoDot = mod.checkManifest('packages/cli-nodot/package.json', {
    bin: 'bin/cli',
    cpu: ['x64'],
    name: 'tool-linux-x64',
    os: ['linux'],
  })
  assert.equal(cliNoDot.length, 1)
  assert.match(cliNoDot[0]!.saw, /has no dotted kind axis/)

  // NAPI with pack-app suffix -> domain violation
  const napiPackApp = mod.checkManifest('packages/napi-packapp/package.json', {
    main: 'index.node',
    name: 'addon-linux-x64',
  })
  assert.equal(napiPackApp.length, 1)
  assert.match(napiPackApp[0]!.saw, /carries a pack-app/)

  // NAPI with wasm32-wasi suffix -> missing dotted kind axis
  const napiWasi = mod.checkManifest('packages/napi-wasi/package.json', {
    main: 'index.node',
    name: 'addon-wasm32-wasi',
  })
  assert.equal(napiWasi.length, 1)
  assert.match(napiWasi[0]!.saw, /has no dotted kind axis/)

  // NAPI with valid suffix + mismatched engine -> engine findings
  const napiEngine = mod.checkManifest('packages/napi-engine/package.json', {
    cpu: ['arm64'],
    main: 'index.node',
    name: 'addon-linux-x64-gnu',
    os: ['darwin'],
  })
  assert.equal(napiEngine.length, 2)

  // NAPI with valid suffix + matching engine -> missing dotted kind axis
  const napiNoDot = mod.checkManifest('packages/napi-nodot/package.json', {
    cpu: ['x64'],
    main: 'index.node',
    name: 'addon-linux-x64-gnu',
    os: ['linux'],
  })
  assert.equal(napiNoDot.length, 1)
  assert.match(napiNoDot[0]!.saw, /has no dotted kind axis/)
})

test('runCheck skips malformed manifests, returns 0 when clean, and fails with diagnostics when violations exist', t => {
  const cleanRepo = createTempRepo(t)
  writeManifest(cleanRepo, 'ok', {
    bin: 'bin/tool',
    cpu: ['x64'],
    name: 'tool.exe.linux-x64',
    os: ['linux'],
  })
  const badDir = path.join(cleanRepo, 'packages', 'malformed')
  mkdirSync(badDir, { recursive: true })
  writeFileSync(path.join(badDir, 'package.json'), '{not json')

  assert.equal(mod.runCheck(cleanRepo), 0)
  assert.equal(state.loggerCalls.length, 0)

  const badRepo = createTempRepo(t)
  writeManifest(badRepo, 'bad', {
    bin: 'bin/tool',
    name: 'tool.wasm',
  })
  assert.equal(mod.runCheck(badRepo), 1)
  assert.equal(state.loggerCalls.length, 1)
  assert.equal(state.loggerCalls[0]!.level, 'fail')
  assert.match(
    state.loggerCalls[0]!.message,
    /\[platform-tails-match-naming-domain\]/,
  )
  assert.match(
    state.loggerCalls[0]!.message,
    /packages[/\\]bad[/\\]package\.json/,
  )
})

test('entrypoint registers runMain, executes main against mocked REPO_ROOT, and CLI handles --describe', t => {
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /per-platform package tail/)
  assert.match(entry.meta.help, /platform-tails-match-naming-domain\.mts/)

  const repo = createTempRepo(t)
  state.repoRoot = repo
  writeManifest(repo, 'ok', {
    files: ['tool.wasm'],
    name: 'tool.wasm',
  })
  process.exitCode = undefined
  entry.fn()
  assert.equal(process.exitCode, 0)

  writeManifest(repo, 'bad', {
    bin: 'bin/tool',
    name: 'tool.wasm',
  })
  process.exitCode = undefined
  entry.fn()
  assert.equal(process.exitCode, 1)

  const cliResult = spawnSync(process.execPath, [SCRIPT_PATH, '--describe'], {
    encoding: 'utf8',
  })
  assert.equal(cliResult.status, 0, cliResult.stderr)
  assert.match(cliResult.stdout, /per-platform package tail/)
})
