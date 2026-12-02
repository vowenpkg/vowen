import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface BotSigningMockState {
  collectCalls: Array<{ options: unknown; patterns: readonly string[] }>
  debugCalls: Array<{ args: unknown[]; ns: string }>
  fails: string[]
  groupDepth: number
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
  trackedFiles: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.botSigningEmailMatchesKeyMocks')
const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-bot-signing-'))

const mockState: BotSigningMockState = {
  collectCalls: [],
  debugCalls: [],
  fails: [],
  groupDepth: 0,
  isMain: true,
  logs: [],
  repoRoot: tempRoot,
  runMainCalls: [],
  trackedFiles: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:bot-signing-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.botSigningEmailMatchesKeyMocks')]
          export function isMainModule() { return state.isMain }
        `,
      }
    }
    if (url === 'mock:bot-signing-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.botSigningEmailMatchesKeyMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:bot-signing-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.botSigningEmailMatchesKeyMocks')]
          export function getScriptLogger() {
            return {
              info: msg => state.logs.push(msg),
              log: msg => state.logs.push(msg),
              warn: msg => state.fails.push(msg),
              error: msg => state.fails.push(msg),
              fail: msg => state.fails.push(msg),
              group: () => { state.groupDepth += 1 },
              groupEnd: () => { state.groupDepth -= 1 },
            }
          }
        `,
      }
    }
    if (url === 'mock:bot-signing-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.botSigningEmailMatchesKeyMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:bot-signing-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.botSigningEmailMatchesKeyMocks')]
          export function debugNs(ns, ...args) {
            state.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:bot-signing-tracked-globs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.botSigningEmailMatchesKeyMocks')]
          export async function collectTrackedFiles(patterns, options) {
            state.collectCalls.push({ patterns, options })
            return state.trackedFiles
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/bot-signing-email-matches-key.mts',
      )
    ) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:bot-signing-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:bot-signing-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:bot-signing-script-output' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:bot-signing-paths' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:bot-signing-debug' }
      }
      if (specifier === '../fs/tracked-globs.mts') {
        return { shortCircuit: true, url: 'mock:bot-signing-tracked-globs' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { classifyBotSigningEmail, main, scanRepo } =
  await import('../../../../.vowen/scripts/check/bot-signing-email-matches-key.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

function resetMocks(): void {
  mockState.collectCalls = []
  mockState.debugCalls = []
  mockState.fails = []
  mockState.groupDepth = 0
  mockState.logs = []
  mockState.trackedFiles = []
  rmSync(path.join(tempRoot, '.github'), { recursive: true, force: true })
}

test('entrypoint guard registers main with SCRIPT_META and executes callback', async () => {
  resetMocks()
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /bare socket-bot key-UID email/)
  assert.match(entry.meta.help, /--quiet/)

  assert.equal(await entry.fn(), 0)
})

test('classifyBotSigningEmail handles empty, non-numeric, non-GPG numeric, and all GPG signals', () => {
  assert.equal(classifyBotSigningEmail('a.yml', '   \n  '), null)
  assert.equal(
    classifyBotSigningEmail(
      'a.yml',
      'user.email socket-bot@users.noreply.github.com\nsetup-git-signing',
    ),
    null,
  )

  const webFlow = classifyBotSigningEmail(
    'a.yml',
    'committer: 94589996+socket-bot@users.noreply.github.com\nsigned-commits: true',
  )
  assert.deepEqual(webFlow, {
    gpgSigns: false,
    issues: [],
    ok: true,
    usesNumericBotEmail: true,
  })

  const gpgSignals = [
    'uses: ./.github/actions/setup-git-signing',
    'key: ${{ secrets.BOT_GPG_PRIVATE_KEY }}',
    'gpg --batch --import key.asc',
    'git config commit.gpgsign true',
    'git tag -s v1.0.0 -m release',
    'git commit -m "chore: bump" -S',
  ]
  for (const signal of gpgSignals) {
    const verdict = classifyBotSigningEmail(
      'release.yml',
      `git config user.email 94589996+socket-bot@users.noreply.github.com\n${signal}`,
    )
    assert.ok(verdict)
    assert.equal(verdict.gpgSigns, true)
    assert.equal(verdict.usesNumericBotEmail, true)
    assert.equal(verdict.ok, false)
    assert.equal(verdict.issues.length, 1)
    assert.match(verdict.issues[0]!, /socket-bot@users\.noreply\.github\.com/)
  }
})

test('scanRepo skips missing and unreadable workflow files and returns violations', async () => {
  resetMocks()
  const wfDir = path.join(tempRoot, '.github', 'workflows')
  mkdirSync(wfDir, { recursive: true })
  mkdirSync(path.join(wfDir, 'dir.yml'))
  writeFileSync(
    path.join(wfDir, 'clean.yml'),
    'email: socket-bot@users.noreply.github.com\nBOT_GPG_PRIVATE_KEY\n',
    'utf8',
  )
  writeFileSync(
    path.join(wfDir, 'webflow.yaml'),
    'email: 94589996+socket-bot@users.noreply.github.com\n',
    'utf8',
  )
  writeFileSync(
    path.join(wfDir, 'bad.yml'),
    'email: 94589996+socket-bot@users.noreply.github.com\ngit tag -s v1\n',
    'utf8',
  )

  mockState.trackedFiles = [
    '.github/workflows/missing.yml',
    '.github/workflows/dir.yml',
    '.github/workflows/clean.yml',
    '.github/workflows/webflow.yaml',
    '.github/workflows/bad.yml',
  ]

  const findings = await scanRepo(tempRoot)
  assert.equal(mockState.collectCalls.length, 1)
  assert.deepEqual(mockState.collectCalls[0], {
    options: { cwd: tempRoot, expectMatches: true },
    patterns: ['.github/workflows/*.yml', '.github/workflows/*.yaml'],
  })
  assert.equal(findings.length, 1)
  assert.equal(findings[0]!.file, '.github/workflows/bad.yml')
})

test('main handles clean, --quiet, and failing runs with exitCode', async () => {
  const origArgv = process.argv
  const origExitCode = process.exitCode
  try {
    resetMocks()
    process.argv = ['node', 'bot-signing-email-matches-key.mts']
    process.exitCode = undefined
    assert.equal(await main(), 0)
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]!.ns, 'vowen:check')

    resetMocks()
    process.argv = ['node', 'bot-signing-email-matches-key.mts', '--quiet']
    assert.equal(await main(), 0)
    assert.equal(mockState.debugCalls.length, 0)

    resetMocks()
    const wfDir = path.join(tempRoot, '.github', 'workflows')
    mkdirSync(wfDir, { recursive: true })
    writeFileSync(
      path.join(wfDir, 'bad.yml'),
      'email: 94589996+socket-bot@users.noreply.github.com\nsetup-git-signing\n',
      'utf8',
    )
    mockState.trackedFiles = ['.github/workflows/bad.yml']
    process.argv = ['node', 'bot-signing-email-matches-key.mts']
    assert.equal(await main(), 1)
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.groupDepth, 0)
    assert.ok(
      mockState.fails.some(line =>
        line.includes('[bot-signing-email-matches-key] 1 workflow(s)'),
      ),
    )
    assert.ok(mockState.fails.includes('.github/workflows/bad.yml'))
    assert.ok(
      mockState.logs.some(line =>
        line.includes('Fix: set the committer email to the bare'),
      ),
    )
  } finally {
    process.argv = origArgv
    process.exitCode = origExitCode
  }
})
