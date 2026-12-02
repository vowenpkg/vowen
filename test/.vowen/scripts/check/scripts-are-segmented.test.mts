import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it, mock } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface GitSyncMockResult {
  status: number | null
  stdout?: string | Buffer | undefined
}

interface SegmentedMockState {
  alwaysTrackedOverride?: ((file: string) => boolean) | undefined
  collectTrackedFilesOverride?: (() => Promise<string[]>) | undefined
  debugs: Array<[string, string]>
  gitSyncOverride?:
    | ((args: readonly string[], options?: unknown) => GitSyncMockResult)
    | undefined
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const initRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-scripts-segmented-init-'),
)

const MOCK_KEY = Symbol.for('vowen.test.scriptsAreSegmented')
const state: SegmentedMockState = {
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
  path.join(SCRIPTS_DIR, 'check/scripts-are-segmented.mts'),
).href
const GIT_EXEC_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'git/exec.mts')).href
const TRACKED_GLOBS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'fs/tracked-globs.mts'),
).href
const TRACKED_SURFACE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'github/tracked-surface.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:sas-paths' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:sas-debug' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:sas-git-exec' }
      }
      if (specifier === '../fs/tracked-globs.mts') {
        return { shortCircuit: true, url: 'mock:sas-tracked-globs' }
      }
      if (specifier === '../github/tracked-surface.mts') {
        return { shortCircuit: true, url: 'mock:sas-tracked-surface' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:sas-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:sas-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:sas-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.scriptsAreSegmented')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:sas-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.scriptsAreSegmented')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:sas-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { gitSync as realGitSync } from ${JSON.stringify(GIT_EXEC_URL)}
          const s = globalThis[Symbol.for('vowen.test.scriptsAreSegmented')]
          export function gitSync(args, options) {
            return s.gitSyncOverride
              ? s.gitSyncOverride(args, options)
              : realGitSync(args, options)
          }
        `,
      }
    }
    if (url === 'mock:sas-tracked-globs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { collectTrackedFiles as realCollect } from ${JSON.stringify(TRACKED_GLOBS_URL)}
          const s = globalThis[Symbol.for('vowen.test.scriptsAreSegmented')]
          export function collectTrackedFiles(patterns, config) {
            return s.collectTrackedFilesOverride
              ? s.collectTrackedFilesOverride()
              : realCollect(patterns, config)
          }
        `,
      }
    }
    if (url === 'mock:sas-tracked-surface') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { isAlwaysTrackedSurface as realPred } from ${JSON.stringify(TRACKED_SURFACE_URL)}
          const s = globalThis[Symbol.for('vowen.test.scriptsAreSegmented')]
          export function isAlwaysTrackedSurface(relPath) {
            return s.alwaysTrackedOverride
              ? s.alwaysTrackedOverride(relPath)
              : realPred(relPath)
          }
        `,
      }
    }
    if (url === 'mock:sas-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.scriptsAreSegmented')].isMain
          }
        `,
      }
    }
    if (url === 'mock:sas-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.scriptsAreSegmented')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  SCRIPTS_DIR: SCRIPT_ROOT_DIR,
  SEGMENT_DIRS,
  findUnsegmentedEntries,
  isPayloadAuthor,
  main,
  trackedVowenPaths,
} = await import('../../../../.vowen/scripts/check/scripts-are-segmented.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sas-'))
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

function initTempGitRepo(root: string): void {
  const gitEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  }
  const initRes = spawnSync('git', ['init', '-q'], {
    cwd: root,
    encoding: 'utf8',
    env: gitEnv,
  })
  assert.equal(initRes.status, 0)
}

describe('scripts-are-segmented', () => {
  const originalArgv = process.argv
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.argv = originalArgv
    process.exitCode = originalExitCode
    state.alwaysTrackedOverride = undefined
    state.collectTrackedFilesOverride = undefined
    state.debugs = []
    state.gitSyncOverride = undefined
    state.setRepoRoot?.(initRoot)
  })

  after(() => {
    rmSync(initRoot, { recursive: true, force: true })
  })

  it('wires main entrypoint via runMain when executed as main module', async t => {
    assert.equal(SCRIPT_ROOT_DIR, 'scripts')
    assert.deepEqual([...SEGMENT_DIRS].toSorted(), ['repo', 'vowen'])
    assert.equal(state.runMainCalls.length, 1)
    const entry = state.runMainCalls[0]!
    assert.equal(entry.meta.json, 'result')
    assert.match(entry.meta.help, /--quiet/)

    const root = makeTempDir(t)
    state.setRepoRoot?.(root)
    process.argv = ['node', 'script.mts', '--quiet']
    await entry.fn()
    assert.equal(state.debugs.length, 0)
  })

  it('findUnsegmentedEntries detects unsegmented dirs and loose files while ignoring valid tiers', () => {
    const entries = findUnsegmentedEntries([
      'src/index.mts',
      '.vowen/scripts/check/foo.mts',
      'scripts/',
      'scripts/.gitkeep',
      'scripts/_shared/util.mts',
      'scripts/_scratch.mts',
      'scripts/vowen/ok.mts',
      'scripts/repo/ok.mts',
      'scripts/custom/a.mts',
      'scripts/custom/b.mts',
      'scripts\\win\\c.mts',
      'scripts/loose.mts',
    ])
    assert.deepEqual(entries, ['custom/', 'loose.mts', 'win/'])
  })

  it('isPayloadAuthor returns true only when template/base/universal/scripts/vowen exists', t => {
    const memberRoot = makeTempDir(t)
    assert.equal(isPayloadAuthor(memberRoot), false)

    const authorRoot = makeTempDir(t)
    mkdirSync(
      path.join(
        authorRoot,
        'template',
        'base',
        'universal',
        'scripts',
        'vowen',
      ),
      { recursive: true },
    )
    assert.equal(isPayloadAuthor(authorRoot), true)
  })

  it('trackedVowenPaths reads git index and handles non-git dirs and empty stdout', t => {
    const nonGitRoot = makeTempDir(t)
    assert.deepEqual(trackedVowenPaths(nonGitRoot), [])

    const gitRoot = makeTempDir(t)
    initTempGitRepo(gitRoot)
    writeFile(path.join(gitRoot, 'scripts/vowen/a.mts'), '// a\n')
    writeFile(path.join(gitRoot, 'scripts/vowen/sub/b.mts'), '// b\n')
    const addRes = spawnSync('git', ['add', 'scripts/vowen'], {
      cwd: gitRoot,
      encoding: 'utf8',
    })
    assert.equal(addRes.status, 0)

    assert.deepEqual(trackedVowenPaths(gitRoot), [
      'scripts/vowen/a.mts',
      'scripts/vowen/sub/b.mts',
    ])

    state.gitSyncOverride = () => ({ status: 0, stdout: undefined })
    assert.deepEqual(trackedVowenPaths(gitRoot), [])

    state.gitSyncOverride = () => ({
      status: 0,
      stdout: 'scripts\\vowen\\win.mts\r\n\r\nscripts/vowen/unix.mts\n',
    })
    assert.deepEqual(trackedVowenPaths(gitRoot), [
      'scripts/vowen/win.mts',
      'scripts/vowen/unix.mts',
    ])
  })

  it('main handles clean member, clean payload author, and --quiet mode', async t => {
    const memberRoot = makeTempDir(t)
    state.setRepoRoot?.(memberRoot)

    process.argv = ['node', 'script.mts']
    await main()
    assert.equal(process.exitCode, originalExitCode)
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        'scripts/ is segmented into vowen/ + repo/, and the vowen payload is untracked.',
      ],
    ])

    state.debugs = []
    const authorRoot = makeTempDir(t)
    mkdirSync(
      path.join(
        authorRoot,
        'template',
        'base',
        'universal',
        'scripts',
        'vowen',
      ),
      { recursive: true },
    )
    state.setRepoRoot?.(authorRoot)
    state.gitSyncOverride = () => ({
      status: 0,
      stdout: 'scripts/vowen/should-be-ignored-for-author.mts\n',
    })
    await main()
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        'scripts/ is segmented into vowen/ + repo/ (payload author, vowen tree tracked by design).',
      ],
    ])

    state.debugs = []
    process.argv = ['node', 'script.mts', '--quiet']
    await main()
    assert.equal(state.debugs.length, 0)
  })

  it('main reports singular/plural unsegmented entries and tracked vowen paths', async t => {
    const root = makeTempDir(t)
    state.setRepoRoot?.(root)
    process.argv = ['node', 'script.mts']

    // Singular unsegmented entry
    writeFile(path.join(root, 'scripts/loose.mts'), '// loose\n')
    const singleStderr = await captureStderr(() => main())
    assert.equal(process.exitCode, 1)
    assert.match(
      singleStderr,
      /scripts\/ has 1 unsegmented entry: loose\.mts\./,
    )
    assert.match(singleStderr, /Every script lives under/)
    assert.match(singleStderr, /Fix: `git mv scripts\/<name>/)

    // Plural unsegmented + tracked vowen paths (filtering out always-tracked surface)
    process.exitCode = originalExitCode
    state.collectTrackedFilesOverride = async () => [
      'scripts/custom/a.mts',
      'scripts/loose.mts',
    ]
    state.gitSyncOverride = () => ({
      status: 0,
      stdout: [
        'scripts/vowen/always-ok.mts',
        'scripts/vowen/extra-a.mts',
        'scripts/vowen/extra-b.mts',
      ].join('\n'),
    })
    state.alwaysTrackedOverride = file => file === 'scripts/vowen/always-ok.mts'

    const bothStderr = await captureStderr(() => main())
    assert.equal(process.exitCode, 1)
    assert.match(
      bothStderr,
      /scripts\/ has 2 unsegmented entries: custom\/, loose\.mts\./,
    )
    assert.match(
      bothStderr,
      /\.vowen\/scripts\/ has 2 tracked path\(s\) outside the declared bootstrap surface\./,
    )
    assert.match(bothStderr, /That tree arrives from the vowen-pack release/)
    assert.match(bothStderr, /Fix: untrack only the reported payload paths/)
  })
})
