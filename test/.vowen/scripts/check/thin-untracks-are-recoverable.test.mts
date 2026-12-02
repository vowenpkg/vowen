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
  stdout: string
}

interface MockState {
  failMessages: string[]
  isProducer: boolean
  logMessages: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot?: ((next: string) => void) | undefined
  spawnResult: SpawnSyncResult
}

const MOCK_KEY = Symbol.for('vowen.thin-untracks-are-recoverable.test.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/thin-untracks-are-recoverable.mts'),
).href

const initialRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-tuar-init-'))
const originalArgv = [...process.argv]
const originalExitCode = process.exitCode

const mockState: MockState = {
  failMessages: [],
  isProducer: false,
  logMessages: [],
  repoRoot: initialRepo,
  runMainCalls: [],
  spawnResult: { status: 1, stdout: '' },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:tuar-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.thin-untracks-are-recoverable.test.mocks')]
          export let REPO_ROOT = state.repoRoot
          state.setRepoRoot = next => { REPO_ROOT = next }
        `,
      }
    }
    if (url === 'mock:tuar-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.thin-untracks-are-recoverable.test.mocks')]
          export function spawnSync() {
            return state.spawnResult
          }
        `,
      }
    }
    if (url === 'mock:tuar-membership') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.thin-untracks-are-recoverable.test.mocks')]
          export function isVowenPackProducer() {
            return state.isProducer
          }
        `,
      }
    }
    if (url === 'mock:tuar-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.thin-untracks-are-recoverable.test.mocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.failMessages.push(msg),
              fail: msg => state.failMessages.push(msg),
              log: msg => state.logMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:tuar-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:tuar-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.thin-untracks-are-recoverable.test.mocks')]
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
        return { shortCircuit: true, url: 'mock:tuar-paths' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:tuar-child-process' }
      }
      if (specifier === '../member/vowen-membership.mts') {
        return { shortCircuit: true, url: 'mock:tuar-membership' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:tuar-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:tuar-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:tuar-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  auditUntrackSet,
  main,
  resolveCheckoutExcludePath,
  vowenBlockPathEntries,
} =
  await import('../../../../.vowen/scripts/check/thin-untracks-are-recoverable.mts')

function setupHydrationRepo(
  t: { after: (fn: () => void) => void },
  excludeText: string,
  appliedText?: string,
) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tuar-repo-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const excludeRel = '.git/info/exclude'
  const excludeAbs = path.join(dir, excludeRel)
  mkdirSync(path.dirname(excludeAbs), { recursive: true })
  writeFileSync(excludeAbs, excludeText, 'utf8')
  if (appliedText !== undefined) {
    const appliedAbs = path.join(dir, '.cache/vowen/vowen/applied-files')
    mkdirSync(path.dirname(appliedAbs), { recursive: true })
    writeFileSync(appliedAbs, appliedText, 'utf8')
  }
  mockState.setRepoRoot?.(dir)
  mockState.spawnResult = { status: 0, stdout: `${excludeRel}\n` }
  return dir
}

afterEach(() => {
  mockState.failMessages.length = 0
  mockState.isProducer = false
  mockState.logMessages.length = 0
  mockState.setRepoRoot?.(initialRepo)
  mockState.spawnResult = { status: 1, stdout: '' }
  process.argv = [...originalArgv]
  process.exitCode = originalExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initialRepo, { recursive: true, force: true })
})

describe('thin-untracks-are-recoverable', () => {
  it('registers the entrypoint with SCRIPT_META', async () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    mockState.isProducer = true
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
  })

  it('extracts only literal repo-relative file entries from vowen-pack blocks', () => {
    assert.deepEqual(vowenBlockPathEntries('node_modules/\n.DS_Store\n'), [])

    const excludeText = [
      '# <vowen-pack>',
      '',
      '# comment inside block',
      '!keep-me.txt',
      '/anchored.json',
      'glob/*.log',
      'build/',
      '  .claude\\hooks\\a.mts  ',
      '.vowen/scripts/b.mts',
      '# </vowen-pack>',
      '.claude/ignored-outside.mts',
      '# <vowen-pack>',
      'scripts/c.mjs',
      '# </vowen-pack>',
    ].join('\n')

    assert.deepEqual(vowenBlockPathEntries(excludeText), [
      '.claude/hooks/a.mts',
      '.vowen/scripts/b.mts',
      'scripts/c.mjs',
    ])
  })

  it('resolves checkout exclude path from git rev-parse output or returns undefined', () => {
    mockState.spawnResult = { status: 128, stdout: '' }
    assert.equal(resolveCheckoutExcludePath(initialRepo), undefined)

    mockState.spawnResult = { status: 0, stdout: '.git/info/exclude\n' }
    assert.equal(
      resolveCheckoutExcludePath(initialRepo),
      path.resolve(initialRepo, '.git/info/exclude'),
    )
  })

  it('audits ignored paths into mustStayTracked and unrecoverable sets', () => {
    const result = auditUntrackSet(
      [
        '.npmrc',
        '.DS_Store',
        '.claude\\hooks\\shipped.mts',
        '.claude/hooks/missing.mts',
      ],
      ['.claude/hooks/shipped.mts'],
    )

    assert.deepEqual(result, {
      mustStayTracked: ['.npmrc'],
      unrecoverable: ['.claude/hooks/missing.mts'],
    })
  })

  it('passes for producer when hydration state is missing and respects --quiet', async () => {
    mockState.isProducer = true
    mockState.spawnResult = { status: 1, stdout: '' }

    process.argv = ['node', 'script.mts']
    await main()
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.logMessages.length, 1)
    assert.match(mockState.logMessages[0]!, /producer/)

    mockState.logMessages.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    await main()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.logMessages, [])
  })

  it('fails for non-producer member when hydration state is missing', async () => {
    mockState.isProducer = false
    mockState.spawnResult = { status: 1, stdout: '' }

    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.failMessages.length, 2)
    assert.match(mockState.failMessages[0]!, /no vowen gitignore block/)
  })

  it('handles empty vowen ignore entries for producer and non-producer', async t => {
    setupHydrationRepo(t, '# empty exclude\n', '.claude/hooks/shipped.mts\n')

    mockState.isProducer = true
    process.argv = ['node', 'script.mts']
    await main()
    assert.equal(process.exitCode, 0)
    assert.match(mockState.logMessages[0]!, /no per-file vowen ignore entries/)

    mockState.logMessages.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    await main()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.logMessages, [])

    mockState.isProducer = false
    process.argv = ['node', 'script.mts']
    await main()
    assert.equal(process.exitCode, 1)
    assert.match(mockState.failMessages[0]!, /no per-file vowen ignore entries/)
  })

  it('passes when all untracked entries are shipped by the bundle', async t => {
    setupHydrationRepo(
      t,
      '# <vowen-pack>\n.claude/hooks/a.mts\n# </vowen-pack>\n',
      '.claude/hooks/a.mts\n',
    )

    process.argv = ['node', 'script.mts']
    await main()
    assert.equal(process.exitCode, 0)
    assert.match(
      mockState.logMessages[0]!,
      /all 1 untracked path\(s\) are shipped/,
    )

    mockState.logMessages.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    await main()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.logMessages, [])
  })

  it('fails with both unrecoverable and always-tracked diagnostics', async t => {
    setupHydrationRepo(
      t,
      '# <vowen-pack>\n.claude/hooks/lost.mts\n.npmrc\n# </vowen-pack>\n',
      '.claude/hooks/other.mts\n',
    )

    await main()
    assert.equal(process.exitCode, 1)
    assert.ok(
      mockState.failMessages.some(msg =>
        msg.includes('1 untracked path(s) the bundle does NOT ship'),
      ),
    )
    assert.ok(
      mockState.failMessages.some(msg =>
        msg.includes('.claude/hooks/lost.mts'),
      ),
    )
    assert.ok(
      mockState.failMessages.some(msg =>
        msg.includes('1 always-tracked path(s) are untracked'),
      ),
    )
    assert.ok(mockState.failMessages.some(msg => msg.includes('.npmrc')))
  })
})
