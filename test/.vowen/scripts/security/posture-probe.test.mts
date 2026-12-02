import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after, mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type {
  GitSyncOptions,
  GitSyncResult,
} from '../../../../.vowen/scripts/git/exec.mts'

interface PostureProbeMockState {
  gitSyncCalls: Array<{
    args: readonly string[]
    options: GitSyncOptions | undefined
  }>
  gitSyncHandler: (
    args: readonly string[],
    options?: GitSyncOptions,
  ) => Partial<GitSyncResult>
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/security/posture-probe.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.posture-probe.mocks')

const state: PostureProbeMockState = {
  gitSyncCalls: [],
  gitSyncHandler: () => ({ status: 0, stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

const GIT_EXEC_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.posture-probe.mocks')]
export function gitSync(args, options) {
  state.gitSyncCalls.push({ args: [...args], options })
  return state.gitSyncHandler(args, options)
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL && specifier === '../git/exec.mts') {
      return { shortCircuit: true, url: GIT_EXEC_MOCK_URL }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
})

const {
  LINGUIST_TO_CODEQL,
  parseAutomatedSecurityFixes,
  parseDefaultSetup,
  parseDependabotYml,
  parseLinguistLanguages,
  parseRepoSecurity,
  parseVulnerabilityAlerts,
  presentCodeqlLanguages,
  scanPresentLanguages,
} = await import('../../../../.vowen/scripts/security/posture-probe.mts')

test('LINGUIST_TO_CODEQL is frozen with expected mappings', () => {
  assert.equal(Object.isFrozen(LINGUIST_TO_CODEQL), true)
  assert.equal(Object.getPrototypeOf(LINGUIST_TO_CODEQL), null)
  assert.equal(LINGUIST_TO_CODEQL['TypeScript'], 'javascript-typescript')
  assert.equal(LINGUIST_TO_CODEQL['C++'], 'c-cpp')
  assert.equal(LINGUIST_TO_CODEQL['Shell'], undefined)
})

test('parseDefaultSetup handles failures, configured/not-configured states, and invalid payloads', () => {
  assert.deepEqual(
    parseDefaultSetup({
      ok: false,
      stderr: 'gh: Code Security must be enabled (HTTP 403)',
      stdout: '',
    }),
    { state: 'ghas-required' },
  )
  assert.deepEqual(
    parseDefaultSetup({
      ok: false,
      stderr: '',
      stdout: '{"message":"Code Security must be enabled","status":"403"}',
    }),
    { state: 'ghas-required' },
  )
  assert.equal(
    parseDefaultSetup({
      ok: false,
      stderr: 'gh: Not Found (HTTP 404)',
      stdout: '',
    }),
    undefined,
  )
  assert.equal(
    parseDefaultSetup({
      ok: false,
      stderr: 'dial tcp: lookup api.github.com: no such host',
      stdout: '',
    }),
    undefined,
  )
  assert.equal(
    parseDefaultSetup({ ok: true, stderr: '', stdout: '{not-json' }),
    undefined,
  )
  assert.equal(
    parseDefaultSetup({
      ok: true,
      stderr: '',
      stdout: JSON.stringify({ state: 'unknown' }),
    }),
    undefined,
  )
  assert.deepEqual(
    parseDefaultSetup({
      ok: true,
      stderr: '',
      stdout: JSON.stringify({
        languages: ['actions', 42, 'javascript-typescript', null],
        query_suite: 'extended',
        state: 'configured',
      }),
    }),
    {
      languages: ['actions', 'javascript-typescript'],
      querySuite: 'extended',
      state: 'configured',
    },
  )
  assert.deepEqual(
    parseDefaultSetup({
      ok: true,
      stderr: '',
      stdout: JSON.stringify({
        languages: 'invalid',
        query_suite: 123,
        state: 'not-configured',
      }),
    }),
    {
      languages: undefined,
      querySuite: undefined,
      state: 'not-configured',
    },
  )
})

test('parseVulnerabilityAlerts distinguishes 204, 404, and unreadable failures', () => {
  assert.equal(
    parseVulnerabilityAlerts({ ok: true, stderr: '', stdout: '' }),
    true,
  )
  assert.equal(
    parseVulnerabilityAlerts({
      ok: false,
      stderr: 'gh: Vulnerability alerts are disabled (HTTP 404)',
      stdout: '',
    }),
    false,
  )
  assert.equal(
    parseVulnerabilityAlerts({
      ok: false,
      stderr: '',
      stdout: '{"status":"404"}',
    }),
    false,
  )
  assert.equal(
    parseVulnerabilityAlerts({
      ok: false,
      stderr: 'gh: Server Error (HTTP 500)',
      stdout: '',
    }),
    undefined,
  )
  assert.equal(
    parseVulnerabilityAlerts({
      ok: false,
      stderr: 'network timeout',
      stdout: '',
    }),
    undefined,
  )
})

test('parseAutomatedSecurityFixes reads boolean enabled and ignores invalid shapes', () => {
  assert.equal(
    parseAutomatedSecurityFixes({ ok: false, stderr: 'HTTP 404', stdout: '' }),
    undefined,
  )
  assert.equal(
    parseAutomatedSecurityFixes({ ok: true, stderr: '', stdout: 'invalid' }),
    undefined,
  )
  assert.equal(
    parseAutomatedSecurityFixes({
      ok: true,
      stderr: '',
      stdout: JSON.stringify({ enabled: 'yes' }),
    }),
    undefined,
  )
  assert.equal(
    parseAutomatedSecurityFixes({
      ok: true,
      stderr: '',
      stdout: JSON.stringify({ enabled: true, paused: true }),
    }),
    true,
  )
  assert.equal(
    parseAutomatedSecurityFixes({
      ok: true,
      stderr: '',
      stdout: JSON.stringify({ enabled: false, paused: false }),
    }),
    false,
  )
})

test('parseRepoSecurity parses visibility, default branch, and secret scanning fields', () => {
  assert.equal(
    parseRepoSecurity({ ok: false, stderr: 'error', stdout: '' }),
    undefined,
  )
  assert.equal(
    parseRepoSecurity({ ok: true, stderr: '', stdout: 'not-json' }),
    undefined,
  )
  assert.equal(
    parseRepoSecurity({ ok: true, stderr: '', stdout: 'null' }),
    undefined,
  )
  assert.equal(
    parseRepoSecurity({ ok: true, stderr: '', stdout: '"hello"' }),
    undefined,
  )

  assert.deepEqual(
    parseRepoSecurity({
      ok: true,
      stderr: '',
      stdout: JSON.stringify({
        default_branch: 'main',
        security_and_analysis: {
          secret_scanning: { status: 'enabled' },
          secret_scanning_push_protection: { status: 'disabled' },
        },
        visibility: 'public',
      }),
    }),
    {
      defaultBranch: 'main',
      secretScanning: {
        pushProtection: false,
        secretScanning: true,
      },
      visibility: 'public',
    },
  )

  assert.deepEqual(
    parseRepoSecurity({
      ok: true,
      stderr: '',
      stdout: JSON.stringify({
        default_branch: 42,
        security_and_analysis: null,
        visibility: 'internal',
      }),
    }),
    {
      secretScanning: undefined,
      visibility: 'internal',
    },
  )

  assert.deepEqual(
    parseRepoSecurity({
      ok: true,
      stderr: '',
      stdout: JSON.stringify({
        security_and_analysis: {
          secret_scanning: { status: 'disabled' },
          secret_scanning_push_protection: {},
        },
        visibility: 'private',
      }),
    }),
    {
      secretScanning: undefined,
      visibility: 'private',
    },
  )

  assert.deepEqual(
    parseRepoSecurity({
      ok: true,
      stderr: '',
      stdout: JSON.stringify({
        visibility: 'custom',
      }),
    }),
    {
      secretScanning: undefined,
      visibility: undefined,
    },
  )
})

test('parseDependabotYml handles 404, non-404 errors, base64 payloads, and decode errors', t => {
  assert.deepEqual(
    parseDependabotYml({
      ok: false,
      stderr: 'gh: Not Found (HTTP 404)',
      stdout: '',
    }),
    { kind: 'absent' },
  )
  assert.equal(
    parseDependabotYml({
      ok: false,
      stderr: 'gh: Forbidden (HTTP 403)',
      stdout: '',
    }),
    undefined,
  )
  assert.equal(
    parseDependabotYml({ ok: true, stderr: '', stdout: 'invalid-json' }),
    undefined,
  )
  assert.equal(
    parseDependabotYml({
      ok: true,
      stderr: '',
      stdout: JSON.stringify({ content: 'abc', encoding: 'utf8' }),
    }),
    undefined,
  )
  assert.equal(
    parseDependabotYml({
      ok: true,
      stderr: '',
      stdout: JSON.stringify({ content: 123, encoding: 'base64' }),
    }),
    undefined,
  )

  const yamlText = 'version: 2\nupdates: []\n'
  assert.deepEqual(
    parseDependabotYml({
      ok: true,
      stderr: '',
      stdout: JSON.stringify({
        content: Buffer.from(yamlText, 'utf8').toString('base64'),
        encoding: 'base64',
      }),
    }),
    { kind: 'present', text: yamlText },
  )

  const bufferMock = mock.method(Buffer, 'from', () => {
    throw new Error('decode failed')
  })
  t.after(() => {
    bufferMock.mock.restore()
  })
  assert.equal(
    parseDependabotYml({
      ok: true,
      stderr: '',
      stdout: JSON.stringify({ content: 'YWJj', encoding: 'base64' }),
    }),
    undefined,
  )
})

test('parseLinguistLanguages maps known languages and ignores unknown or malformed payloads', () => {
  assert.equal(
    parseLinguistLanguages({ ok: false, stderr: 'err', stdout: '' }),
    undefined,
  )
  assert.equal(
    parseLinguistLanguages({ ok: true, stderr: '', stdout: 'bad-json' }),
    undefined,
  )
  assert.equal(
    parseLinguistLanguages({ ok: true, stderr: '', stdout: 'null' }),
    undefined,
  )
  assert.equal(
    parseLinguistLanguages({ ok: true, stderr: '', stdout: '["TypeScript"]' }),
    undefined,
  )
  assert.deepEqual(
    parseLinguistLanguages({
      ok: true,
      stderr: '',
      stdout: JSON.stringify({
        Dockerfile: 100,
        JavaScript: 200,
        Python: 300,
        Shell: 50,
        TypeScript: 500,
      }),
    }),
    ['actions', 'javascript-typescript', 'python'],
  )
})

test('presentCodeqlLanguages normalizes paths and excludes fixtures', () => {
  assert.deepEqual(
    presentCodeqlLanguages([
      String.raw`src\index.ts`,
      'test/fixtures/sample.rb',
      'cmd/main.go',
    ]),
    ['actions', 'go', 'javascript-typescript'],
  )
})

test('scanPresentLanguages inspects local git trees and handles missing or failing git', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'posture-probe-test-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  assert.equal(scanPresentLanguages(dir), undefined)

  mkdirSync(path.join(dir, '.git'))

  state.gitSyncCalls = []
  state.gitSyncHandler = () => ({ status: 1, stdout: '' })
  assert.equal(scanPresentLanguages(dir), undefined)
  assert.deepEqual(state.gitSyncCalls, [
    { args: ['-C', dir, 'ls-files'], options: { maxBuffer: 64 * 1024 * 1024 } },
  ])

  state.gitSyncHandler = () => ({
    status: 0,
    stdout: 'src/app.mts\r\nfixtures/bad.py\nlib/tool.rs\n',
  })
  assert.deepEqual(scanPresentLanguages(dir), [
    'actions',
    'javascript-typescript',
    'rust',
  ])

  state.gitSyncHandler = () => ({
    status: 0,
    stdout: null as unknown as string,
  })
  assert.deepEqual(scanPresentLanguages(dir), ['actions'])
})
