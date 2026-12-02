import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface SpawnSyncResult {
  status: number | null
  stdout: string | null | undefined
}

interface MockState {
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  failMessages: string[]
  logMessages: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot?: ((next: string) => void) | undefined
  spawnCalls: Array<{
    args: readonly string[]
    cmd: string
    options: unknown
  }>
  spawnSyncResult: SpawnSyncResult
  warnMessages: string[]
}

const MOCK_KEY = Symbol.for(
  'vowen.vowen-controlled-files-are-classified.test.mocks',
)
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/vowen-controlled-files-are-classified.mts'),
).href

const initialRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-cfac-init-'))
const originalExitCode = process.exitCode

const mockState: MockState = {
  debugCalls: [],
  failMessages: [],
  logMessages: [],
  repoRoot: initialRepo,
  runMainCalls: [],
  spawnCalls: [],
  spawnSyncResult: { status: 1, stdout: '' },
  warnMessages: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cfac-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.vowen-controlled-files-are-classified.test.mocks')]
          export let REPO_ROOT = state.repoRoot
          state.setRepoRoot = next => { REPO_ROOT = next }
        `,
      }
    }
    if (url === 'mock:cfac-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.vowen-controlled-files-are-classified.test.mocks')]
          export function spawnSync(cmd, args, options) {
            state.spawnCalls.push({ cmd, args, options })
            return state.spawnSyncResult
          }
        `,
      }
    }
    if (url === 'mock:cfac-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.vowen-controlled-files-are-classified.test.mocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.failMessages.push(msg),
              fail: msg => state.failMessages.push(msg),
              info: msg => state.logMessages.push(msg),
              log: msg => state.logMessages.push(msg),
              warn: msg => state.warnMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:cfac-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.vowen-controlled-files-are-classified.test.mocks')]
          export function debugNs(namespaces, ...args) {
            state.debugCalls.push({ namespaces, args })
          }
        `,
      }
    }
    if (url === 'mock:cfac-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:cfac-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.vowen-controlled-files-are-classified.test.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:cfac-paths' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:cfac-child-process' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:cfac-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:cfac-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:cfac-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:cfac-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  NATIVE_HANDLER_FILES,
  buildClassificationModel,
  findRootCopyDrift,
  findUnclassifiedFiles,
  gitIgnoredUnder,
  isClassified,
  main,
  walkBaseFiles,
} =
  await import('../../../../.vowen/scripts/check/vowen-controlled-files-are-classified.mts')

function writeRepoFile(root: string, rel: string, content: string): void {
  const abs = path.join(root, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

function setupFakeVowenRepo(
  t: { after: (fn: () => void) => void },
  options: {
    bundleJson?: string
    conditionalFiles?: Record<string, string>
    rootFiles?: Record<string, string>
    templateFiles: Record<string, string>
    winnerMap?: Record<string, string | undefined>
  },
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cfac-repo-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  mkdirSync(path.join(dir, 'template/base/universal'), { recursive: true })
  for (const [rel, content] of Object.entries(options.templateFiles)) {
    writeRepoFile(dir, path.join('template/base/universal', rel), content)
  }
  if (options.conditionalFiles) {
    for (const [rel, content] of Object.entries(options.conditionalFiles)) {
      writeRepoFile(dir, path.join('template/base/conditional', rel), content)
    }
  }
  if (options.rootFiles) {
    for (const [rel, content] of Object.entries(options.rootFiles)) {
      writeRepoFile(dir, rel, content)
    }
  }
  if (options.bundleJson !== undefined) {
    writeRepoFile(
      dir,
      'scripts/repo/commit-sync/manifest/bundle.json',
      options.bundleJson,
    )
  }

  writeRepoFile(
    dir,
    'scripts/repo/commit-sync/manifest.mts',
    `
      export const IDENTICAL_FILES = ['identical.txt', 'drifted.txt', 'no-winner.txt', 'missing-root.txt', 'dir-mirror']
      export const OPTIONAL_IDENTICAL_FILES = ['absent-optional.txt']
      export const PRESET_FILES = ['preset.txt']
      export const EXPECTED_FILES = ['expected.txt']
      export const EXTRAS = [
        { path: 'hybrid.txt', hybrid: 'merge' },
        { path: 'non-hybrid.txt' },
      ]
      export const CONDITIONAL_FILES = [{ files: ['cond-only.txt'] }]
    `,
  )

  const winnerMapJson = JSON.stringify(options.winnerMap ?? {})
  writeRepoFile(
    dir,
    'scripts/repo/commit-sync/template-layers.mts',
    `
      import path from 'node:path'
      const winners = ${winnerMapJson}
      export function resolveTemplateSource(relPath) {
        return { winner: winners[relPath] }
      }
      export function layerAbsPath(layer, relPath) {
        return path.join(${JSON.stringify(dir)}, layer, relPath)
      }
    `,
  )

  writeRepoFile(
    dir,
    'scripts/repo/commit-sync/vowen-config.mts',
    `
      export function composeOptionsFor(targetDir) {
        return { targetDir }
      }
    `,
  )

  mockState.setRepoRoot?.(dir)
  return dir
}

afterEach(() => {
  mockState.debugCalls.length = 0
  mockState.failMessages.length = 0
  mockState.logMessages.length = 0
  mockState.setRepoRoot?.(initialRepo)
  mockState.spawnCalls.length = 0
  mockState.spawnSyncResult = { status: 1, stdout: '' }
  mockState.warnMessages.length = 0
  process.exitCode = originalExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initialRepo, { recursive: true, force: true })
})

describe('vowen-controlled-files-are-classified', () => {
  it('registers the entrypoint with SCRIPT_META', async () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, undefined)
  })

  it('builds a classification model and classifies exact, prefix, hybrid, and native paths', () => {
    const defaultModel = buildClassificationModel({
      carveOuts: ['carved'],
      conditionalFiles: ['cond.txt'],
      expectedFiles: ['exp.txt'],
      identicalFiles: ['dir', 'exact.txt'],
      optionalIdenticalFiles: ['opt.txt'],
      presetFiles: ['preset.txt'],
    })

    assert.deepEqual(defaultModel.hybridFiles, [])
    assert.equal(defaultModel.nativeHandlerFiles, NATIVE_HANDLER_FILES)
    assert.equal(isClassified(NATIVE_HANDLER_FILES[0]!, defaultModel), true)
    assert.equal(isClassified('exact.txt', defaultModel), true)
    assert.equal(isClassified('dir/nested/file.mts', defaultModel), true)
    assert.equal(isClassified('carved/sub.json', defaultModel), true)
    assert.equal(isClassified('dir-other/file.mts', defaultModel), false)
    assert.equal(isClassified('unclassified.txt', defaultModel), false)

    const customModel = buildClassificationModel({
      carveOuts: [],
      conditionalFiles: [],
      expectedFiles: [],
      hybridFiles: ['hybrid.json'],
      identicalFiles: [],
      nativeHandlerFiles: ['custom-native.md'],
      optionalIdenticalFiles: [],
      presetFiles: [],
    })

    assert.equal(isClassified('hybrid.json', customModel), true)
    assert.equal(isClassified('custom-native.md', customModel), true)
    assert.equal(isClassified('README.md', customModel), false)
  })

  it('walks base files while skipping .DS_Store and never-walked entries', t => {
    const missingDir = path.join(
      os.tmpdir(),
      'vowen-cfac-missing-dir-does-not-exist',
    )
    assert.deepEqual(walkBaseFiles(missingDir), [])

    const baseDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cfac-walk-'))
    t.after(() => rmSync(baseDir, { recursive: true, force: true }))

    writeRepoFile(baseDir, 'b.txt', 'b')
    writeRepoFile(baseDir, 'a/c.txt', 'c')
    writeRepoFile(baseDir, '.DS_Store', 'junk')
    writeRepoFile(baseDir, '.git/HEAD', 'ref')
    writeRepoFile(baseDir, 'node_modules/pkg/index.js', 'x')
    writeRepoFile(baseDir, 'temp.swp', 'swap')

    assert.deepEqual(walkBaseFiles(baseDir), ['a/c.txt', 'b.txt'])
  })

  it('parses git check-ignore output and skips spawning on empty path lists', () => {
    assert.deepEqual(gitIgnoredUnder(initialRepo, []), new Set())
    assert.equal(mockState.spawnCalls.length, 0)

    mockState.spawnSyncResult = {
      status: 0,
      stdout: 'ignored\\a.txt\r\n\n  ignored/b.txt  \n',
    }
    const ignored = gitIgnoredUnder(initialRepo, ['ignored/a.txt', 'kept.txt'])
    assert.deepEqual(ignored, new Set(['ignored/a.txt', 'ignored/b.txt']))
    assert.equal(mockState.spawnCalls.length, 1)

    mockState.spawnSyncResult = { status: 128, stdout: undefined }
    assert.deepEqual(gitIgnoredUnder(initialRepo, ['kept.txt']), new Set())
  })

  it('finds unclassified files excluding gitignored and classified entries', t => {
    const baseDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cfac-unclass-'))
    t.after(() => rmSync(baseDir, { recursive: true, force: true }))

    writeRepoFile(baseDir, 'classified.txt', 'ok')
    writeRepoFile(baseDir, 'ignored.txt', 'ok')
    writeRepoFile(baseDir, 'orphan.txt', 'bad')

    mockState.spawnSyncResult = { status: 0, stdout: 'ignored.txt\n' }
    const model = buildClassificationModel({
      carveOuts: [],
      conditionalFiles: [],
      expectedFiles: [],
      identicalFiles: ['classified.txt'],
      optionalIdenticalFiles: [],
      presetFiles: [],
    })

    assert.deepEqual(findUnclassifiedFiles(baseDir, model), ['orphan.txt'])
  })

  it('detects root copy drift and skips absent files or missing winners', () => {
    const files = new Map<string, string>([
      [path.join('/repo', 'same.txt'), 'same'],
      [path.join('/tpl', 'same.txt'), 'same'],
      [path.join('/repo', 'drifted.txt'), 'old'],
      [path.join('/tpl', 'drifted.txt'), 'new'],
      [path.join('/repo', 'no-winner.txt'), 'x'],
      [path.join('/repo', 'missing-tpl.txt'), 'x'],
    ])

    const drift = findRootCopyDrift({
      fileEntries: [
        'absent-root.txt',
        'same.txt',
        'drifted.txt',
        'no-winner.txt',
        'missing-tpl.txt',
      ],
      readFile: abs => files.get(abs),
      repoRoot: '/repo',
      resolveWinnerAbs: entry =>
        entry === 'no-winner.txt' ? undefined : path.join('/tpl', entry),
    })

    assert.deepEqual(drift, [
      {
        file: 'drifted.txt',
        message: 'root copy differs from its resolved template source',
      },
    ])
  })

  it('main returns early when template/base/universal is absent', async t => {
    const emptyRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-cfac-empty-'))
    t.after(() => rmSync(emptyRoot, { recursive: true, force: true }))
    mockState.setRepoRoot?.(emptyRoot)

    await main()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.failMessages, [])
    assert.deepEqual(mockState.debugCalls, [])
  })

  it('main passes when all universal and conditional files are classified and logs drift warnings', async t => {
    setupFakeVowenRepo(t, {
      bundleJson: JSON.stringify({ carveOuts: ['carved'] }),
      conditionalFiles: {
        'not-a-dir.txt': 'ignored non-dir entry',
        'rust/cond-only.txt': 'cond',
      },
      rootFiles: {
        'drifted.txt': 'stale-root',
        'identical.txt': 'same-bytes',
        'no-winner.txt': 'root-only',
      },
      templateFiles: {
        'carved/extra.txt': 'carved',
        'dir-mirror/inner.txt': 'mirror',
        'drifted.txt': 'fresh-template',
        'expected.txt': 'exp',
        'hybrid.txt': 'hybrid',
        'identical.txt': 'same-bytes',
        'missing-root.txt': 'only-in-tpl',
        'no-winner.txt': 'tpl',
        'preset.txt': 'preset',
      },
      winnerMap: {
        'drifted.txt': 'template/base/universal',
        'identical.txt': 'template/base/universal',
        'missing-root.txt': 'template/base/universal',
        'no-winner.txt': undefined,
      },
    })

    await main()

    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.failMessages, [])
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]?.namespaces, 'vowen:check')
    assert.equal(mockState.warnMessages.length, 1)
    assert.match(
      mockState.warnMessages[0]!,
      /\[report-only\] 1 vowen-controlled/,
    )
    assert.ok(mockState.logMessages.some(msg => msg.includes('drifted.txt')))
  })

  it('main fails with exitCode 1 when unclassified files exist and bundle.json is missing or non-array', async t => {
    setupFakeVowenRepo(t, {
      bundleJson: JSON.stringify({ carveOuts: 'not-an-array' }),
      templateFiles: {
        'unclassified.txt': 'oops',
      },
    })

    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.failMessages.length, 1)
    assert.ok(
      mockState.logMessages.some(msg => msg.includes('unclassified.txt')),
    )

    mockState.failMessages.length = 0
    mockState.logMessages.length = 0
    process.exitCode = undefined

    setupFakeVowenRepo(t, {
      templateFiles: {
        'another-unclassified.txt': 'oops',
      },
    })

    await main()
    assert.equal(process.exitCode, 1)
    assert.ok(
      mockState.logMessages.some(msg =>
        msg.includes('another-unclassified.txt'),
      ),
    )
  })
})
