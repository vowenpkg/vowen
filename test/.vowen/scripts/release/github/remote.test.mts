import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'

import type { ScriptMeta } from '../../../../../.vowen/scripts/process/main/run.mts'
import type { WorkflowDispatchSpec } from '../../../../../.vowen/scripts/registry/remote-dispatch.mts'

interface RemoteMockState {
  dispatchCalls: Array<{
    options: { dryRun?: boolean | undefined } | undefined
    spec: WorkflowDispatchSpec
  }>
  dispatchResult: number
  logs: string[]
  runMainCalls: Array<{
    fn: () => unknown
    meta: ScriptMeta
  }>
  scriptArgs: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.releaseGithubRemoteMocks')

const mockState: RemoteMockState = {
  dispatchCalls: [],
  dispatchResult: 0,
  logs: [],
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const PARENT_SUFFIX = '/.vowen/scripts/release/github/remote.mts'

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:release-remote-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:release-remote-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseGithubRemoteMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:release-remote-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseGithubRemoteMocks')]
          export function getScriptArgs() {
            return [...state.scriptArgs]
          }
        `,
      }
    }
    if (url === 'mock:release-remote-dispatch') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseGithubRemoteMocks')]
          export async function runWorkflowDispatch(spec, options) {
            state.dispatchCalls.push({ spec, options })
            return state.dispatchResult
          }
        `,
      }
    }
    if (url === 'mock:release-remote-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseGithubRemoteMocks')]
          export const logger = {
            log: message => state.logs.push(message),
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (!context.parentURL?.endsWith(PARENT_SUFFIX)) {
      return nextResolve(specifier, context)
    }
    if (specifier === '../../process/is-main-module.mts') {
      return { shortCircuit: true, url: 'mock:release-remote-is-main' }
    }
    if (specifier === '../../process/main/run.mts') {
      return { shortCircuit: true, url: 'mock:release-remote-run-main' }
    }
    if (specifier === '../../process/script-output.mts') {
      return { shortCircuit: true, url: 'mock:release-remote-script-output' }
    }
    if (specifier === '../../registry/remote-dispatch.mts') {
      return { shortCircuit: true, url: 'mock:release-remote-dispatch' }
    }
    if (specifier === '../../registry/shared.mts') {
      return { shortCircuit: true, url: 'mock:release-remote-shared' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  GITHUB_RELEASE_WORKFLOW,
  buildGithubReleaseInputs,
  buildGithubReleaseSpec,
  main,
  parseGithubReleaseArgs,
} = await import('../../../../../.vowen/scripts/release/github/remote.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetState(t: test.TestContext): void {
  const prevExitCode = process.exitCode
  mockState.dispatchCalls.length = 0
  mockState.dispatchResult = 0
  mockState.logs.length = 0
  mockState.scriptArgs = []
  process.exitCode = undefined
  t.after(() => {
    process.exitCode = prevExitCode
  })
}

test('entrypoint guard registers runMain with script metadata and executes main via callback', async t => {
  resetState(t)
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(typeof entry.meta.describe, 'string')
  assert.match(entry.meta.help, /release:github/u)
  assert.equal(entry.meta.json, 'result')

  mockState.scriptArgs = ['--dry-run']
  await entry.fn()
  assert.equal(mockState.dispatchCalls.length, 1)
  assert.equal(mockState.dispatchCalls[0]?.options?.dryRun, true)
})

test('parseGithubReleaseArgs parses defaults, flags, empty tag, and ignores unknown flags', () => {
  assert.deepEqual(parseGithubReleaseArgs([]), {
    release: false,
    tag: undefined,
    repo: undefined,
    ref: undefined,
    dryRun: false,
  })

  assert.deepEqual(
    parseGithubReleaseArgs([
      '--release',
      '--tag',
      'v1.2.3',
      '--repo',
      'owner/name',
      '--ref',
      'main',
      '--dry-run',
      '--unknown-flag',
      'positional',
    ]),
    {
      release: true,
      tag: 'v1.2.3',
      repo: 'owner/name',
      ref: 'main',
      dryRun: true,
    },
  )

  assert.deepEqual(parseGithubReleaseArgs(['--tag', '']), {
    release: false,
    tag: undefined,
    repo: undefined,
    ref: undefined,
    dryRun: false,
  })
})

test('buildGithubReleaseInputs and buildGithubReleaseSpec construct workflow dispatch payload', () => {
  assert.equal(GITHUB_RELEASE_WORKFLOW, 'release-github.yml')

  assert.deepEqual(
    buildGithubReleaseInputs({
      release: false,
      tag: undefined,
      repo: undefined,
      ref: undefined,
      dryRun: false,
    }),
    { release: 'false' },
  )

  assert.deepEqual(
    buildGithubReleaseSpec({
      release: true,
      tag: 'v2.0.0',
      repo: 'org/pkg',
      ref: 'v2.0.0',
      dryRun: false,
    }),
    {
      workflow: 'release-github.yml',
      repo: 'org/pkg',
      ref: 'v2.0.0',
      inputs: {
        release: 'true',
        tag: 'v2.0.0',
      },
    },
  )
})

test('main dispatches CI dry-run by default and leaves exitCode unset when dispatch returns 0', async t => {
  resetState(t)
  mockState.scriptArgs = []
  mockState.dispatchResult = 0

  await main()

  assert.deepEqual(mockState.logs, ['remote github release — CI dry-run'])
  assert.deepEqual(mockState.dispatchCalls, [
    {
      spec: {
        workflow: 'release-github.yml',
        repo: undefined,
        ref: undefined,
        inputs: { release: 'false' },
      },
      options: { dryRun: false },
    },
  ])
  assert.equal(process.exitCode, undefined)
})

test('main formats release mode, tag, repo, dry-run and forwards non-zero exitCode', async t => {
  resetState(t)
  mockState.scriptArgs = [
    '--release',
    '--tag',
    'v3.1.0',
    '--repo',
    'acme/widget',
    '--ref',
    'release-3.1',
    '--dry-run',
  ]
  mockState.dispatchResult = 7

  await main()

  assert.deepEqual(mockState.logs, [
    'remote github release — RELEASE (real) (tag v3.1.0), repo acme/widget [local dry-run: not dispatched]',
  ])
  assert.deepEqual(mockState.dispatchCalls, [
    {
      spec: {
        workflow: 'release-github.yml',
        repo: 'acme/widget',
        ref: 'release-3.1',
        inputs: { release: 'true', tag: 'v3.1.0' },
      },
      options: { dryRun: true },
    },
  ])
  assert.equal(process.exitCode, 7)
})
