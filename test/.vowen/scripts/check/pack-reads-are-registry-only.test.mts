import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface PackReadsMockState {
  collectTrackedFiles?:
    | ((
        patterns: readonly string[],
        config: { cwd: string; dot?: boolean | undefined },
      ) => Promise<string[]>)
    | undefined
  failMessages: string[]
  logMessages: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<number> | number
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for('vowen.pack-reads-are-registry-only.test.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/pack-reads-are-registry-only.mts'),
).href
const TRACKED_GLOBS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'fs/tracked-globs.mts'),
).href
const SHARED_UTILS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/_shared/utils.mts'),
).href
const RUN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href

const initialRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-pack-reads-init-'),
)
const mockState: PackReadsMockState = {
  failMessages: [],
  logMessages: [],
  repoRoot: initialRepo,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pack-reads-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.pack-reads-are-registry-only.test.mocks')]
          export const REPO_ROOT = state.repoRoot
          export function getRepoRoot() { return state.repoRoot }
        `,
      }
    }
    if (url === 'mock:pack-reads-tracked-globs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from ${JSON.stringify(TRACKED_GLOBS_URL)}
          const state = globalThis[Symbol.for('vowen.pack-reads-are-registry-only.test.mocks')]
          export async function collectTrackedFiles(patterns, config) {
            if (state.collectTrackedFiles) {
              return state.collectTrackedFiles(patterns, config)
            }
            return real.collectTrackedFiles(patterns, config)
          }
        `,
      }
    }
    if (url === 'mock:pack-reads-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export * from ${JSON.stringify(SHARED_UTILS_URL)}
          const state = globalThis[Symbol.for('vowen.pack-reads-are-registry-only.test.mocks')]
          export function getDefaultLogger() {
            return {
              error: msg => state.failMessages.push(msg),
              fail: msg => state.failMessages.push(msg),
              log: msg => state.logMessages.push(msg),
              step: msg => state.logMessages.push(msg),
              substep: msg => state.failMessages.push(msg),
              warn: msg => state.failMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:pack-reads-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:pack-reads-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { isJsonRequested } from ${JSON.stringify(RUN_URL)}
          const state = globalThis[Symbol.for('vowen.pack-reads-are-registry-only.test.mocks')]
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
        return { shortCircuit: true, url: 'mock:pack-reads-paths' }
      }
      if (specifier === '../fs/tracked-globs.mts') {
        return { shortCircuit: true, url: 'mock:pack-reads-tracked-globs' }
      }
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:pack-reads-utils' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:pack-reads-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:pack-reads-run' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { findReleaseDownloads, formatFailure, main, mentionsPack, scanRepo } =
  await import('../../../../.vowen/scripts/check/pack-reads-are-registry-only.mts')

const originalArgv = [...process.argv]
const originalDebug = process.env['SOCKET_DEBUG']

afterEach(() => {
  mockState.collectTrackedFiles = undefined
  mockState.failMessages.length = 0
  mockState.logMessages.length = 0
  mockState.repoRoot = initialRepo
  process.argv = [...originalArgv]
  if (originalDebug === undefined) {
    delete process.env['SOCKET_DEBUG']
  } else {
    process.env['SOCKET_DEBUG'] = originalDebug
  }
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initialRepo, { recursive: true, force: true })
})

describe('pack-reads-are-registry-only', () => {
  it('registers the entrypoint with runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'native')
  })

  it('mentionsPack detects pack tokens only', () => {
    assert.equal(mentionsPack("const id = 'vowen-pack'"), true)
    assert.equal(mentionsPack('read publish-bundle-manifest.json'), true)
    assert.equal(mentionsPack('gh release download v1.0.0'), false)
  })

  it('findReleaseDownloads detects release+download argv pairs and skips comments', () => {
    const offending = [
      'spawn("gh", [',
      "  'release',",
      "  'download',",
      "  '--repo',",
      '])',
      '',
      'spawn("gh", [',
      "  'release',",
      '  tag,',
      '  flag,',
      "  'download',",
      '])',
    ].join('\r\n')
    assert.deepEqual(findReleaseDownloads(offending), [3, 11])

    const tooFarAndComments = [
      "  'download',",
      "  // 'release',",
      "  * 'download',",
      "  'release',",
      '  a,',
      '  b,',
      '  c,',
      "  'download',",
      "  'release',",
      "  'list',",
    ].join('\n')
    assert.deepEqual(findReleaseDownloads(tooFarAndComments), [])
  })

  it('scanRepo scans pack-related files and handles empty and unreadable files', async t => {
    const emptyDir = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-pack-reads-empty-'),
    )
    t.after(() => rmSync(emptyDir, { recursive: true, force: true }))
    assert.deepEqual(await scanRepo(emptyDir), {
      filesScanned: 0,
      findings: [],
    })

    const repoDir = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-pack-reads-repo-'),
    )
    t.after(() => rmSync(repoDir, { recursive: true, force: true }))
    mkdirSync(path.join(repoDir, 'src'), { recursive: true })
    writeFileSync(
      path.join(repoDir, 'src/unrelated.mts'),
      "spawn('gh', [\n  'release',\n  'download',\n])\n",
      'utf8',
    )
    writeFileSync(
      path.join(repoDir, 'src/clean-pack.mjs'),
      "export const p = 'vowen-pack'\n",
      'utf8',
    )
    writeFileSync(
      path.join(repoDir, 'src/bad-pack.mts'),
      [
        "const manifest = 'publish-bundle-manifest'",
        "spawn('gh', [",
        "  'release',",
        "  'download',",
        '])',
      ].join('\n'),
      'utf8',
    )

    const result = await scanRepo(repoDir)
    assert.equal(result.filesScanned, 2)
    assert.deepEqual(result.findings, [{ file: 'src/bad-pack.mts', line: 4 }])

    // Unreadable tracked file should be skipped gracefully.
    mockState.collectTrackedFiles = async () => ['does-not-exist.mts']
    assert.deepEqual(await scanRepo(repoDir), {
      filesScanned: 0,
      findings: [],
    })
  })

  it('formatFailure renders findings with remediation guidance', () => {
    const text = formatFailure({
      filesScanned: 3,
      findings: [{ file: 'a/b.mts', line: 12 }],
    })
    assert.match(text, /1 location\(s\) read the vowen pack/)
    assert.match(text, /a\/b\.mts:12/)
    assert.match(text, /_shared\/pack-fetcher\.mts/)
  })

  it('main handles clean, failing, --quiet, and --json modes', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pack-reads-main-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(
      path.join(dir, 'ok.mts'),
      "export const pkg = 'vowen-pack'\n",
      'utf8',
    )

    // Clean run (non-quiet) via the runMain callback too.
    process.argv = ['node', 'script.mts']
    delete process.env['SOCKET_DEBUG']
    mockState.collectTrackedFiles = async () => ['ok.mts']
    // Wait: REPO_ROOT is captured at module load from mockState.repoRoot (initialRepo).
    writeFileSync(
      path.join(initialRepo, 'ok.mts'),
      "export const pkg = 'vowen-pack'\n",
      'utf8',
    )
    assert.equal(await mockState.runMainCalls[0]!.fn(), 0)

    // Clean run with --quiet and --json.
    process.argv = ['node', 'script.mts', '--quiet']
    assert.equal(await main(), 0)

    process.argv = ['node', 'script.mts', '--json']
    assert.equal(await main(), 0)
    assert.equal(mockState.logMessages.length, 1)
    assert.deepEqual(JSON.parse(mockState.logMessages[0]!), {
      filesScanned: 1,
      findings: [],
    })

    // Failing run in prose and --json modes.
    writeFileSync(
      path.join(initialRepo, 'bad.mts'),
      "const x = 'vowen-pack'\nspawn('gh', [\n  'release',\n  'download',\n])\n",
      'utf8',
    )
    mockState.collectTrackedFiles = async () => ['bad.mts']
    mockState.logMessages.length = 0
    mockState.failMessages.length = 0

    process.argv = ['node', 'script.mts']
    assert.equal(await main(), 1)
    assert.equal(mockState.failMessages.length, 1)
    assert.match(mockState.failMessages[0]!, /bad\.mts:4/)

    process.argv = ['node', 'script.mts', '--json']
    assert.equal(await main(), 1)
    assert.deepEqual(JSON.parse(mockState.logMessages[0]!), {
      filesScanned: 1,
      findings: [{ file: 'bad.mts', line: 4 }],
    })
  })
})
