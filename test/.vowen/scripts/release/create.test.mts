import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

interface CreateMockState {
  gitShortShaImpl: (cwd: string) => Promise<string>
  importSeq: number
  logs: Array<{ level: 'fail' | 'log' | 'success'; message: string }>
  repoRoot: string
  runInheritCalls: Array<{ args: string[]; cmd: string; cwd: string }>
  runInheritImpl: (cmd: string, args: string[], cwd: string) => Promise<number>
  runMainCalls: Array<{ fn: () => Promise<void>; meta: unknown }>
  scriptArgs: string[]
}

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'release-create-test-'))

const MOCK_KEY = Symbol.for('vowen.test.releaseCreateMocks')
const mockState: CreateMockState = {
  gitShortShaImpl: async () => 'abc1234',
  importSeq: 0,
  logs: [],
  repoRoot: tempRoot,
  runInheritCalls: [],
  runInheritImpl: async () => 0,
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPT_RESULT_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/process/script-result.mts'),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:create-script-result') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export { abortScript } from ${JSON.stringify(SCRIPT_RESULT_URL)}`,
      }
    }
    if (url === 'mock:create-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseCreateMocks')]
          export function getScriptArgs(options = {}) {
            return [...(options.argv ?? state.scriptArgs)]
          }
          export function getScriptLogger() {
            return {
              fail(message) { state.logs.push({ level: 'fail', message }) },
              log(message) { state.logs.push({ level: 'log', message }) },
              success(message) { state.logs.push({ level: 'success', message }) },
            }
          }
        `,
      }
    }
    if (url === 'mock:create-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseCreateMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:create-registry-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseCreateMocks')]
          export function gitShortSha(cwd) { return state.gitShortShaImpl(cwd) }
          export function runInherit(cmd, args, cwd) {
            state.runInheritCalls.push({ cmd, args: [...args], cwd })
            return state.runInheritImpl(cmd, args, cwd)
          }
        `,
      }
    }
    if (url === 'mock:create-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:create-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseCreateMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:create-node-url') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import realUrl from 'node:url'
          const state = globalThis[Symbol.for('vowen.test.releaseCreateMocks')]
          export default {
            ...realUrl,
            pathToFileURL(filePath) {
              const u = realUrl.pathToFileURL(filePath)
              state.importSeq += 1
              return { href: u.href + '?v=' + state.importSeq }
            },
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/release/create.mts')) {
      if (specifier === '../process/script-result.mts') {
        return { shortCircuit: true, url: 'mock:create-script-result' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:create-script-output' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:create-paths' }
      }
      if (specifier === '../registry/shared.mts') {
        return { shortCircuit: true, url: 'mock:create-registry-shared' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:create-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:create-run-main' }
      }
      if (specifier === 'node:url') {
        return { shortCircuit: true, url: 'mock:create-node-url' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const createMod = await import('../../../../.vowen/scripts/release/create.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

function resetState(): void {
  mockState.logs.length = 0
  mockState.runInheritCalls.length = 0
  mockState.scriptArgs = []
  mockState.gitShortShaImpl = async () => 'abc1234'
  mockState.runInheritImpl = async () => 0
}

function getMain(): () => Promise<void> {
  assert.equal(mockState.runMainCalls.length, 1)
  return mockState.runMainCalls[0]!.fn
}

function writeProducer(body: string): void {
  const dir = path.join(tempRoot, 'scripts', 'repo', 'release')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'producer.mts'), body)
}

function writeConfig(body: string): void {
  writeFileSync(path.join(tempRoot, 'release-assets.config.mts'), body)
}

test('parseCli parses default, dry-run, --no-pin, and tag flags', () => {
  resetState()
  mockState.scriptArgs = ['--dry-run', '--no-pin', '--tag', 'v9.9.9']
  assert.deepEqual(createMod.parseCli(), {
    dryRun: true,
    noPin: true,
    tagOverride: 'v9.9.9',
  })

  assert.deepEqual(createMod.parseCli({ argv: [] }), {
    dryRun: false,
    noPin: false,
    tagOverride: undefined,
  })

  // Valueless --tag parses as empty string and must not override tag.
  assert.deepEqual(createMod.parseCli({ argv: ['--tag', ''] }), {
    dryRun: false,
    noPin: false,
    tagOverride: undefined,
  })
})

test('collectAssetPaths returns matching files and skips directories', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-create-glob-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  mkdirSync(path.join(dir, 'nested.tar.gz'), { recursive: true })
  writeFileSync(path.join(dir, 'app-linux.tar.gz'), 'binary')
  writeFileSync(path.join(dir, 'ignore.txt'), 'notes')

  const paths = await createMod.collectAssetPaths(dir, ['*.tar.gz'])
  assert.deepEqual(paths, [path.join(dir, 'app-linux.tar.gz')])
})

test('main fails fast when config or producer files are missing or invalid', async () => {
  const main = getMain()

  // Missing release-assets.config.mts
  resetState()
  await assert.rejects(
    () => main(),
    err => {
      assert.equal((err as { exitCode?: number }).exitCode, 1)
      return true
    },
  )
  assert.match(
    mockState.logs[0]?.message ?? '',
    /Missing release-assets\.config\.mts/,
  )

  // release-assets.config.mts without `config` export
  resetState()
  writeConfig('export const notConfig = {}\n')
  await assert.rejects(
    () => main(),
    err => {
      assert.equal((err as { exitCode?: number }).exitCode, 1)
      return true
    },
  )
  assert.match(
    mockState.logs[0]?.message ?? '',
    /must `export const config: ReleaseAssetsConfig/,
  )

  // Valid config, missing producer
  resetState()
  writeConfig(
    `export const config = { buildDir: 'dist', assetPatterns: ['*.tgz'], tag: () => 'v1.0.0' }\n`,
  )
  await assert.rejects(
    () => main(),
    err => {
      assert.equal((err as { exitCode?: number }).exitCode, 1)
      return true
    },
  )
  assert.match(
    mockState.logs[0]?.message ?? '',
    /Missing scripts\/repo\/release\/producer\.mts/,
  )

  // Producer missing required exports
  resetState()
  writeProducer('export const other = 1\n')
  await assert.rejects(
    () => main(),
    err => {
      assert.equal((err as { exitCode?: number }).exitCode, 1)
      return true
    },
  )
  assert.match(
    mockState.logs[0]?.message ?? '',
    /must re-export `writeChecksumsFile` and `updateReleaseAssets`/,
  )
})

test('main handles missing buildDir, empty tag, missing notesFile, dry-run, gh failure, and full release', async t => {
  const main = getMain()
  const origExitCode = process.exitCode
  t.after(() => {
    process.exitCode = origExitCode
  })

  // Write valid producer that creates checksums.txt on disk and records updateReleaseAssets calls.
  writeProducer(`
    import { writeFileSync } from 'node:fs'
    export async function writeChecksumsFile({ outputPath }) {
      writeFileSync(outputPath, 'sha256  artifact.tgz\\n')
      return { 'artifact.tgz': 'sha256' }
    }
    export function updateReleaseAssets(opts) {
      globalThis.__lastPinUpdate = opts
    }
  `)

  // 1. buildDir does not exist
  resetState()
  process.exitCode = 0
  writeConfig(
    `export const config = { buildDir: 'missing-dist', assetPatterns: ['*.tgz'], tag: () => 'v1.0.0' }\n`,
  )
  await main()
  assert.equal(process.exitCode, 1)
  assert.match(mockState.logs[0]?.message ?? '', /buildDir does not exist/)

  // Create buildDir + artifact
  const distDir = path.join(tempRoot, 'dist')
  mkdirSync(distDir, { recursive: true })
  writeFileSync(path.join(distDir, 'artifact.tgz'), 'tgz-bytes')

  // 2. Empty tag returned by config.tag()
  resetState()
  process.exitCode = 0
  writeConfig(
    `export const config = { buildDir: 'dist', assetPatterns: ['*.tgz'], tag: () => '' }\n`,
  )
  await main()
  assert.equal(process.exitCode, 1)
  assert.match(mockState.logs[0]?.message ?? '', /Config did not produce a tag/)

  // 3. Dry-run with pinManifest (logs dry-run pin and dry-run gh without running gh)
  resetState()
  process.exitCode = 0
  mockState.scriptArgs = ['--dry-run', '--tag', 'v1.2.0']
  writeConfig(`
    export const config = {
      buildDir: 'dist',
      assetPatterns: ['*.tgz', 'checksums.txt'],
      tag: ({ date, shortSha }) => date + '-' + shortSha,
      pinManifest: { path: 'release-assets.json', tool: 'mytool', description: 'desc' },
    }
  `)
  await main()
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.runInheritCalls.length, 0)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'log' && l.message.includes('[dry-run] would update'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'success' && l.message === 'Dry-run complete.',
    ),
  )

  // 4. Missing notesFile fails before invoking gh
  resetState()
  process.exitCode = 0
  mockState.scriptArgs = ['--no-pin']
  writeConfig(`
    export const config = {
      buildDir: 'dist',
      assetPatterns: ['*.tgz'],
      tag: ({ shortSha }) => 'v-' + shortSha,
      notesFile: 'MISSING_NOTES.md',
    }
  `)
  await main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('Notes file not found:'),
    ),
  )

  // 5. gh release create exits non-zero
  resetState()
  process.exitCode = 0
  const notesPath = path.join(tempRoot, 'NOTES.md')
  writeFileSync(notesPath, '# Release notes\n')
  writeConfig(`
    export const config = {
      buildDir: 'dist',
      assetPatterns: ['*.tgz'],
      tag: ({ shortSha }) => 'v-' + shortSha,
      notesFile: 'NOTES.md',
      pinManifest: { path: 'release-assets.json', tool: 'mytool', description: 'desc' },
    }
  `)
  mockState.runInheritImpl = async () => 3
  await main()
  assert.equal(process.exitCode, 3)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message === 'gh release create exited 3',
    ),
  )
  assert.equal(
    (globalThis as { __lastPinUpdate?: { tag?: string } }).__lastPinUpdate?.tag,
    'v-abc1234',
  )

  // 6. Full success with gh exit 0
  resetState()
  process.exitCode = 0
  mockState.runInheritImpl = async () => 0
  await main()
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.runInheritCalls[0]?.cmd, 'gh')
  assert.deepEqual(mockState.runInheritCalls[0]?.args, [
    'release',
    'create',
    'v-abc1234',
    path.join(distDir, 'artifact.tgz'),
    path.join(distDir, 'checksums.txt'),
    '--notes-file',
    notesPath,
  ])
  assert.ok(
    mockState.logs.some(
      l => l.level === 'success' && l.message === 'Released v-abc1234',
    ),
  )
  delete (globalThis as { __lastPinUpdate?: unknown }).__lastPinUpdate
})

test('create.mts answers --describe --json and --help cleanly as CLI', () => {
  const cliPath = path.resolve(
    process.cwd(),
    '.vowen/scripts/release/create.mts',
  )
  const describeRun = spawnSync(
    process.execPath,
    [cliPath, '--describe', '--json'],
    { cwd: tempRoot, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(manifest.name, 'create.mts')

  const helpRun = spawnSync(process.execPath, [cliPath, '--help'], {
    cwd: tempRoot,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(
    helpRun.stdout,
    /Usage: node \.vowen\/scripts\/release\/create\.mts/,
  )
})
