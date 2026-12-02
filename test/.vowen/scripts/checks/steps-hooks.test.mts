import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface RecordedStepCall {
  readonly kind: 'run' | 'advisoryStep' | 'releaseStep' | 'advisoryReleaseStep'
  readonly cmd?: string
  readonly cmdArgs: readonly string[]
}

interface StepsHooksMockState {
  buildHookCheckStepsCalls: number
  calls: RecordedStepCall[]
}

const MOCK_KEY = Symbol.for('vowen.steps-hooks.test.mocks')
const CHECKS_DIR = pathToFileURL(
  new URL('../../../../.vowen/scripts/checks/', import.meta.url).pathname,
).pathname
const TARGET_URL = pathToFileURL(`${CHECKS_DIR}steps-hooks.mts`).href

const mockState: StepsHooksMockState = {
  buildHookCheckStepsCalls: 0,
  calls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:steps-hooks-categories') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.steps-hooks.test.mocks')]
          export function buildHookCheckSteps() {
            state.buildHookCheckStepsCalls += 1
            return [
              Object.assign(
                async () => ({
                  label: 'hook-category-stub.mts',
                  ms: 1,
                  ok: true,
                  output: '',
                }),
                { exclusive: true },
              ),
            ]
          }
        `,
      }
    }
    if (url === 'mock:steps-hooks-steps') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.steps-hooks.test.mocks')]
          function makeResult(cmd, cmdArgs) {
            const target = cmdArgs[0] ?? cmd
            const label = target.slice(target.lastIndexOf('/') + 1)
            return { label, ms: 1, ok: true, output: '' }
          }
          export async function run(cmd, cmdArgs) {
            state.calls.push({ kind: 'run', cmd, cmdArgs: [...cmdArgs] })
            return makeResult(cmd, cmdArgs)
          }
          export function advisoryStep(cmdArgs) {
            state.calls.push({ kind: 'advisoryStep', cmdArgs: [...cmdArgs] })
            return Object.assign(
              async () => makeResult('node', cmdArgs),
              { advisory: true },
            )
          }
          export function releaseStep(cmdArgs) {
            state.calls.push({ kind: 'releaseStep', cmdArgs: [...cmdArgs] })
            return async () => makeResult('node', cmdArgs)
          }
          export function advisoryReleaseStep(cmdArgs) {
            state.calls.push({
              kind: 'advisoryReleaseStep',
              cmdArgs: [...cmdArgs],
            })
            return Object.assign(
              async () => makeResult('node', cmdArgs),
              { advisory: true },
            )
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === './categories.mts') {
        return { shortCircuit: true, url: 'mock:steps-hooks-categories' }
      }
      if (specifier === './steps.mts') {
        return { shortCircuit: true, url: 'mock:steps-hooks-steps' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { buildHookAndDocSteps } =
  await import('../../../../.vowen/scripts/checks/steps-hooks.mts')

afterEach(() => {
  mockState.buildHookCheckStepsCalls = 0
  mockState.calls.length = 0
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('buildHookAndDocSteps', () => {
  it('registers all hook, doc, security, and hygiene check steps and executes every step thunk', async () => {
    const steps = buildHookAndDocSteps([])

    assert.equal(mockState.buildHookCheckStepsCalls, 1)
    assert.equal(steps[0]?.exclusive, true)

    // Thunked `run(...)` steps have not fired until each step is invoked.
    const eagerCallsCount = mockState.calls.length
    assert.ok(eagerCallsCount > 0)
    assert.equal(
      mockState.calls.some(call => call.kind === 'run'),
      false,
    )

    const results = await Promise.all(steps.map(step => step()))

    assert.equal(results.length, steps.length)
    assert.equal(results[0]?.label, 'hook-category-stub.mts')
    assert.ok(results.every(result => result.ok))

    const runCalls = mockState.calls.filter(call => call.kind === 'run')
    const advisoryCalls = mockState.calls.filter(
      call => call.kind === 'advisoryStep',
    )
    const releaseCalls = mockState.calls.filter(
      call => call.kind === 'releaseStep',
    )
    const advisoryReleaseCalls = mockState.calls.filter(
      call => call.kind === 'advisoryReleaseStep',
    )

    assert.equal(
      1 +
        runCalls.length +
        advisoryCalls.length +
        releaseCalls.length +
        advisoryReleaseCalls.length,
      steps.length,
    )
    assert.ok(runCalls.every(call => call.cmd === 'node'))

    // Verify helper wrapper assignments and flags on representative steps.
    assert.deepEqual(
      releaseCalls.map(call => call.cmdArgs),
      [['.vowen/scripts/check/check-registrations-resolve.mts']],
    )

    const quietRunArgs = runCalls
      .filter(call => call.cmdArgs.includes('--quiet'))
      .map(call => call.cmdArgs)
    assert.deepEqual(quietRunArgs, [
      ['.vowen/scripts/check/disclosure-content-is-grounded.mts', '--quiet'],
      [
        '.vowen/scripts/check/directory-ignore-patterns-are-recursive.mts',
        '--quiet',
      ],
    ])

    const allScripts = mockState.calls.map(call => call.cmdArgs[0])
    assert.equal(new Set(allScripts).size, allScripts.length)
    assert.ok(
      allScripts.includes(
        '.vowen/scripts/check/repository-paths-are-contained.mts',
      ),
    )
    assert.ok(
      allScripts.includes('.vowen/scripts/check/name-rename-is-complete.mts'),
    )
  })

  it('forwards CLI arguments only to the lint advisory release step', async () => {
    const forwardedArgs = ['--fix', '--quiet']
    const steps = buildHookAndDocSteps(forwardedArgs)

    const lintCall = mockState.calls.find(
      call => call.cmdArgs[0] === '.vowen/scripts/lint.mts',
    )
    assert.deepEqual(lintCall, {
      kind: 'advisoryReleaseStep',
      cmdArgs: ['.vowen/scripts/lint.mts', '--fix', '--quiet'],
    })

    // Ensure other steps do not receive forwardedArgs.
    const otherCalls = mockState.calls.filter(
      call => call.cmdArgs[0] !== '.vowen/scripts/lint.mts',
    )
    assert.equal(
      otherCalls.some(call => call.cmdArgs.includes('--fix')),
      false,
    )

    // Ensure advisory steps carry the advisory flag while non-advisory steps do not.
    const advisoryCount = steps.filter(step => step.advisory).length
    const expectedAdvisoryCount = mockState.calls.filter(
      call =>
        call.kind === 'advisoryStep' || call.kind === 'advisoryReleaseStep',
    ).length
    assert.equal(advisoryCount, expectedAdvisoryCount)

    const results = await Promise.all(steps.map(step => step()))
    assert.equal(results.length, steps.length)
    assert.ok(results.every(result => result.ok))
  })
})
