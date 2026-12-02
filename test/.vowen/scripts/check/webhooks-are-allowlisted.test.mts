import assert from 'node:assert/strict'
import { spawnSync as realSpawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, beforeEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockSpawnResult {
  status: number | null
  stderr?: string | null | undefined
  stdout?: string | null | undefined
}

interface MockState {
  fails: string[]
  logs: string[]
  probeRepo: (repo: { name: string; owner: string }) => {
    status: number
    body?: unknown
    message?: string
  }
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  spawnSyncImpl: (
    command: string,
    args: readonly string[],
    options?: unknown,
  ) => MockSpawnResult
  warns: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.webhooksAreAllowlisted')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/webhooks-are-allowlisted.mts'),
).href
const TARGET_PATH = fileURLToPath(TARGET_URL)
const LOCAL_SETTINGS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'checks/local-settings.mts'),
).href

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-webhooks-allowlist-'))
const mockState: MockState = {
  fails: [],
  logs: [],
  probeRepo: () => ({
    status: 200,
    body: { permissions: { admin: true, pull: true } },
  }),
  repoRoot: tmpRoot,
  runMainCalls: [],
  spawnSyncImpl: () => ({ status: 0, stdout: '[]', stderr: '' }),
  warns: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../checks/local-settings.mts') {
        return { shortCircuit: true, url: 'mock:webhooks-local-settings' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:webhooks-child-process' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:webhooks-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:webhooks-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:webhooks-run-main' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:webhooks-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:webhooks-local-settings') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from ${JSON.stringify(LOCAL_SETTINGS_URL)}
          const state = globalThis[Symbol.for('vowen.test.webhooksAreAllowlisted')]
          export {
            assertSettingsCommandResult,
            requireSettingsValue,
            settingsAuditResult,
          } from ${JSON.stringify(LOCAL_SETTINGS_URL)}
          export function assertLocalSettingsUser() {
            return real.assertLocalSettingsUser({
              ci: false,
              quiet: true,
              probeUser: () => ({ type: 'User', login: 'test-user' }),
            })
          }
          export function selectLocalSettingsRepos(repos, selectors) {
            return real.selectLocalSettingsRepos(repos, selectors, { vowen: true })
          }
          export function filterSettingsRepos(repos) {
            return real.filterSettingsRepos(repos, {
              probe: repo => state.probeRepo(repo),
            })
          }
        `,
      }
    }
    if (url === 'mock:webhooks-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.webhooksAreAllowlisted')]
          export function spawnSync(command, args, options) {
            return state.spawnSyncImpl(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:webhooks-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.webhooksAreAllowlisted')]
          export function getScriptLogger() {
            return {
              error: message => state.fails.push(String(message)),
              fail: message => state.fails.push(String(message)),
              info: message => state.logs.push(String(message)),
              log: message => state.logs.push(String(message)),
              warn: message => state.warns.push(String(message)),
            }
          }
        `,
      }
    }
    if (url === 'mock:webhooks-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:webhooks-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.webhooksAreAllowlisted')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:webhooks-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.webhooksAreAllowlisted')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  WEBHOOK_ALLOWLIST,
  hookIsAllowed,
  hookUrlOrigin,
  main,
  parseHookProbes,
  webhookFindings,
} =
  await import('../../../../.vowen/scripts/check/webhooks-are-allowlisted.mts')
const { vowenReposPath } =
  await import('../../../../.vowen/scripts/check/member-ci-fires-on-push.mts')

const originalArgv = [...process.argv]
const originalExitCode = process.exitCode

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

beforeEach(() => {
  mockState.fails = []
  mockState.logs = []
  mockState.warns = []
  mockState.probeRepo = () => ({
    status: 200,
    body: { permissions: { admin: true, pull: true } },
  })
  mockState.spawnSyncImpl = () => ({ status: 0, stdout: '[]', stderr: '' })
  process.argv = [...originalArgv]
  process.exitCode = undefined
  rmSync(path.join(tmpRoot, '.claude'), { recursive: true, force: true })
})

afterEach(() => {
  process.argv = [...originalArgv]
  process.exitCode = originalExitCode
})

function writeRoster(content: string): string {
  const roster = vowenReposPath(tmpRoot)
  mkdirSync(path.dirname(roster), { recursive: true })
  writeFileSync(roster, content, 'utf8')
  return roster
}

describe('webhooks-are-allowlisted', () => {
  it('parseHookProbes parses valid arrays and rejects malformed payloads', () => {
    assert.equal(parseHookProbes('not json'), undefined)
    assert.equal(parseHookProbes('{}'), undefined)
    assert.equal(parseHookProbes('null'), undefined)
    assert.equal(
      parseHookProbes(JSON.stringify([{ id: '1', url: 'https://a.test' }])),
      undefined,
    )
    assert.equal(
      parseHookProbes(JSON.stringify([{ id: 1, url: 42 }])),
      undefined,
    )
    assert.equal(parseHookProbes(JSON.stringify([null])), undefined)
    assert.deepEqual(
      parseHookProbes(
        JSON.stringify([
          { id: 10, url: 'https://a.test/hook', active: true },
          { id: 20, url: 'https://b.test/hook' },
        ]),
      ),
      [
        { active: true, id: 10, url: 'https://a.test/hook' },
        { active: false, id: 20, url: 'https://b.test/hook' },
      ],
    )
  })

  it('hookIsAllowed enforces repo + prefix matching', () => {
    assert.ok(WEBHOOK_ALLOWLIST.length > 0)
    assert.equal(
      hookIsAllowed('vowen-cli', 'https://www.notion.so/eap/webhook/123'),
      true,
    )
    assert.equal(
      hookIsAllowed('other-repo', 'https://www.notion.so/eap/webhook/123'),
      false,
    )
    assert.equal(
      hookIsAllowed(
        'vowen-cli',
        'https://evil.example/?x=https://www.notion.so/eap/webhook/',
      ),
      false,
    )
    assert.equal(
      hookIsAllowed('custom', 'https://hooks.example.test/v1/abc', [
        { repo: 'custom', urlPrefix: 'https://hooks.example.test/v1/' },
      ]),
      true,
    )
  })

  it('hookUrlOrigin redacts paths beyond the first segment and handles unparseable URLs', () => {
    assert.equal(hookUrlOrigin('not a url'), '(unparseable url)')
    assert.equal(
      hookUrlOrigin('https://example.test/eap/webhook/secret?token=abc'),
      'https://example.test/eap',
    )
    assert.equal(hookUrlOrigin('https://example.test/'), 'https://example.test')
    assert.equal(hookUrlOrigin('https://example.test'), 'https://example.test')
  })

  it('webhookFindings filters allowlisted hooks, handles undefined, and sorts by hookId', () => {
    const repo = { owner: 'example-org', name: 'vowen-cli' }
    assert.deepEqual(webhookFindings(repo, undefined), [])
    assert.deepEqual(
      webhookFindings(repo, [
        {
          active: true,
          id: 1,
          url: 'https://www.notion.so/eap/webhook/allowed',
        },
        {
          active: false,
          id: 30,
          url: 'https://evil.example/hook/secret',
        },
        {
          active: true,
          id: 10,
          url: 'https://other.example',
        },
      ]),
      [
        {
          active: true,
          hookId: 10,
          origin: 'https://other.example',
          owner: 'example-org',
          repo: 'vowen-cli',
        },
        {
          active: false,
          hookId: 30,
          origin: 'https://evil.example/hook',
          owner: 'example-org',
          repo: 'vowen-cli',
        },
      ],
    )
  })

  it('main() registers via runMain and handles missing roster, unauthed gh, invalid JSON, and unmatched --repo', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    // 1. Missing vowen-repos.json -> clean early return
    const missingResult = main()
    assert.equal(missingResult.exitCode, 0)
    assert.deepEqual(mockState.warns, [])

    // 2. Roster exists, gh unauthenticated -> clean early return
    writeRoster('{ invalid json')
    mockState.spawnSyncImpl = () => ({ status: 1, stdout: '', stderr: '' })
    const unauthedResult = main()
    assert.equal(unauthedResult.exitCode, 0)
    assert.deepEqual(mockState.warns, [])

    // 3. gh authenticated, invalid roster JSON -> warning emitted
    mockState.spawnSyncImpl = () => ({ status: 0, stdout: '', stderr: '' })
    const invalidRosterResult = main()
    assert.equal(invalidRosterResult.exitCode, 0)
    assert.equal(mockState.warns.length, 1)
    assert.match(mockState.warns[0] ?? '', /could not read vowen-repos\.json/)

    // 4. Unmatched --repo selector -> fail + exitCode 1
    mockState.warns = []
    writeRoster(
      JSON.stringify({ repos: [{ name: 'vowen-cli', owner: 'example-org' }] }),
    )
    process.argv = [process.execPath, TARGET_PATH, '--repo', 'does-not-exist']
    const unmatchedResult = main()
    assert.equal(unmatchedResult.exitCode, 1)
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0] ?? '', /matched no roster entry/)
  })

  it('main() audits hooks, skips unreadable 404 repos, passes allowlisted hooks, and fails on drift', () => {
    writeRoster(
      JSON.stringify({
        repos: [
          { name: 'vowen-cli', owner: 'example-org' },
          { name: 'vowen-mcp', owner: 'example-org' },
        ],
      }),
    )

    // 1. Unreadable repo (HTTP 404) + allowlisted repo -> 0 findings
    mockState.spawnSyncImpl = (_cmd, args) => {
      if (args[0] === 'auth') {
        return { status: 0, stdout: '', stderr: '' }
      }
      if (args[1]?.includes('vowen-mcp')) {
        return {
          status: 1,
          stdout: '',
          stderr: 'gh: Not Found (HTTP 404)',
        }
      }
      return {
        status: 0,
        stdout: JSON.stringify([
          {
            id: 388_575_923,
            url: 'https://www.notion.so/eap/webhook/secret-token',
            active: true,
          },
        ]),
        stderr: '',
      }
    }
    const cleanResult = main()
    assert.equal(cleanResult.exitCode, 0)
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.warns, [])

    // 2. Unallowlisted active + inactive hooks -> warnings + exitCode 1
    mockState.spawnSyncImpl = (_cmd, args) => {
      if (args[0] === 'auth') {
        return { status: 0, stdout: '', stderr: '' }
      }
      if (args[1]?.includes('vowen-cli')) {
        return {
          status: 0,
          stdout: JSON.stringify([
            { id: 11, url: 'https://evil.test/steal/token', active: true },
            { id: 22, url: 'https://dormant.test/hook', active: false },
          ]),
          stderr: '',
        }
      }
      return { status: 0, stdout: '[]', stderr: '' }
    }
    const driftResult = mockState.runMainCalls[0]!.fn() as {
      exitCode: number
    }
    assert.equal(driftResult.exitCode, 1)
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.warns.length, 3)
    assert.match(mockState.warns[0] ?? '', /2 webhook finding\(s\)/)
    assert.equal(
      mockState.warns[1],
      '  vowen-cli: hook 11 — https://evil.test/steal — matches no allowlist entry for this repo',
    )
    assert.equal(
      mockState.warns[2],
      '  vowen-cli: hook 22 — https://dormant.test/hook (inactive) — matches no allowlist entry for this repo',
    )

    // 3. Unparseable hook stdout (stdout: null) -> throws via requireSettingsValue
    mockState.spawnSyncImpl = (_cmd, args) => {
      if (args[0] === 'auth') {
        return { status: 0, stdout: '', stderr: '' }
      }
      return { status: 0, stdout: null, stderr: '' }
    }
    assert.throws(() => main(), /GitHub settings response is invalid/)
  })

  it('answers --help as a CLI entrypoint', () => {
    const res = realSpawnSync(process.execPath, [TARGET_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /webhooks-are-allowlisted\.mts/)
  })
})
