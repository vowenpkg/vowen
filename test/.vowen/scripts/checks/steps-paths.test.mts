import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'

import { withEnv } from '../../../../.vowen/scripts/env/rewire.mts'

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface StepsPathsMockState {
  spawnCalls: SpawnCall[]
  shouldFail: boolean
}

const MOCK_KEY = Symbol.for('vowen.test.stepsPathsMocks')

const mockState: StepsPathsMockState = {
  shouldFail: false,
  spawnCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:steps-paths-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.stepsPathsMocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            if (state.shouldFail) {
              return Promise.reject(
                Object.assign(new Error('mock failure'), {
                  code: 1,
                  stdout: '',
                  stderr: 'failed: ' + (args[0] ?? command),
                }),
              )
            }
            return Promise.resolve({
              code: 0,
              signal: null,
              stdout: 'ok: ' + (args[0] ?? command),
              stderr: '',
              process: {},
            })
          }
        `,
      }
    }
    if (url === 'mock:steps-paths-tls-child-env') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export async function withFilteredTlsChildEnv(callback) {
            return await callback(process.env)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/checks/steps.mts')) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:steps-paths-child-process' }
      }
      if (specifier === '../process/tls-child-env.mts') {
        return { shortCircuit: true, url: 'mock:steps-paths-tls-child-env' }
      }
    }
    return nextResolve(specifier, context)
  },
})

test.after(() => {
  hooks.deregister()
})

const { buildPathsAndSupplyChainSteps } =
  await import('../../../../.vowen/scripts/checks/steps-paths.mts')
const { buildDependencyCheckSteps, buildTypeCheckSteps } =
  await import('../../../../.vowen/scripts/checks/categories.mts')

test('buildPathsAndSupplyChainSteps runs all interactive checks and skips release steps when VOWEN_CHECK_RELEASE is unset', async () => {
  mockState.shouldFail = false
  mockState.spawnCalls = []

  const steps = buildPathsAndSupplyChainSteps()
  const depCount = buildDependencyCheckSteps().length
  const typeCount = buildTypeCheckSteps().length

  assert.equal(steps.length > depCount + typeCount, true)
  for (const step of steps) {
    assert.equal(typeof step, 'function')
  }

  const results = await withEnv({ VOWEN_CHECK_RELEASE: undefined }, () =>
    Promise.all(steps.map(step => step())),
  )

  assert.equal(results.length, steps.length)
  assert.equal(
    results.every(r => r.ok),
    true,
  )

  const skippedLabels = results.filter(r => r.skipped).map(r => r.label)
  assert.deepEqual(skippedLabels, [
    'workflow-actions-lock-provenance-is-verified.mts',
    'rust.mts',
    'rust.mts',
  ])

  const spawnedScripts = mockState.spawnCalls.map(c => c.args[0])
  assert.equal(mockState.spawnCalls.length, steps.length - 3)
  assert.equal(
    mockState.spawnCalls.every(c => c.command === process.execPath),
    true,
  )
  assert.equal(
    spawnedScripts[0],
    '.vowen/scripts/check/workspace-installation.mts',
  )
  assert.equal(spawnedScripts.includes('.vowen/scripts/type.mts'), true)
  assert.equal(
    spawnedScripts.includes('.vowen/scripts/check/tls-trust-is-enforced.mts'),
    true,
  )
  assert.equal(
    spawnedScripts.includes(
      '.vowen/scripts/check/type-gate-sees-build-types.mts',
    ),
    true,
  )
})

test('buildPathsAndSupplyChainSteps executes release and exclusive steps with expected flags when VOWEN_CHECK_RELEASE is set', async () => {
  mockState.shouldFail = false
  mockState.spawnCalls = []

  const steps = buildPathsAndSupplyChainSteps()

  const advisoryLabels: string[] = []
  const exclusiveLabels: string[] = []

  const results = await withEnv({ VOWEN_CHECK_RELEASE: '1' }, async () => {
    const collected = []
    for (const step of steps) {
      const result = await step()
      collected.push(result)
      if (step.advisory) {
        advisoryLabels.push(result.label)
      }
      if (step.exclusive) {
        exclusiveLabels.push(result.label)
      }
    }
    return collected
  })

  assert.equal(results.length, steps.length)
  assert.equal(
    results.some(r => r.skipped),
    false,
  )
  assert.equal(mockState.spawnCalls.length, steps.length)

  assert.deepEqual(advisoryLabels, [
    'format-write-is-convergent.mts',
    'brand-assets-are-canonically-named.mts',
    'handoff-docs-are-untracked.mts',
    'lock-step-headers-match.mts',
    'settings-vowen-markers-are-short.mts',
    'rust.mts',
    'rust.mts',
    'native-sources-are-doctrine-clean.mts',
    'guard-blocks-are-pithy.mts',
    'glob-lists-are-sorted.mts',
    'platform-tails-match-naming-domain.mts',
    'tracked-files-are-within-size-cap.mts',
    'collections-are-single-sourced.mts',
  ])

  assert.deepEqual(exclusiveLabels, ['type.mts', 'rust.mts', 'rust.mts'])

  const argsByScript = new Map(
    mockState.spawnCalls.map(c => [c.args[0], c.args]),
  )
  assert.deepEqual(
    argsByScript.get('.vowen/scripts/verify-submodule-sparse.mts'),
    ['.vowen/scripts/verify-submodule-sparse.mts', '--check'],
  )
  assert.deepEqual(argsByScript.get('.vowen/scripts/fmt/rust.mts'), [
    '.vowen/scripts/fmt/rust.mts',
    '--check',
  ])
  assert.deepEqual(argsByScript.get('.vowen/scripts/lint/rust.mts'), [
    '.vowen/scripts/lint/rust.mts',
  ])
  assert.deepEqual(
    argsByScript.get('.vowen/scripts/check/paths-are-valid.mts'),
    ['.vowen/scripts/check/paths-are-valid.mts', '--quiet'],
  )
  assert.deepEqual(
    argsByScript.get(
      '.vowen/scripts/check/workflow-actions-lock-provenance-is-verified.mts',
    ),
    ['.vowen/scripts/check/workflow-actions-lock-provenance-is-verified.mts'],
  )
})

test('buildPathsAndSupplyChainSteps propagates check failures as ok: false results', async () => {
  mockState.shouldFail = true
  mockState.spawnCalls = []

  const steps = buildPathsAndSupplyChainSteps()
  const result = await steps[0]!()

  assert.equal(result.ok, false)
  assert.equal(result.label, 'workspace-installation.mts')
  assert.match(
    result.output,
    /failed: \.vowen\/scripts\/check\/workspace-installation\.mts/u,
  )
})
