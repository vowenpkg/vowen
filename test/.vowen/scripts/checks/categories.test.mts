import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

const MOCK_KEY = Symbol.for('vowen.test.checksCategoriesMocks')

interface RecordedCall {
  cmd: string
  cmdArgs: string[]
}

interface CategoriesMockState {
  advisoryCalls: string[][]
  exclusiveCalls: string[][]
  runCalls: RecordedCall[]
}

const mockState: CategoriesMockState = {
  advisoryCalls: [],
  exclusiveCalls: [],
  runCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:checks-steps') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.checksCategoriesMocks')]
          export async function run(cmd, cmdArgs) {
            state.runCalls.push({ cmd, cmdArgs })
            return {
              label: cmdArgs[0] ?? cmd,
              ms: 1,
              ok: true,
              output: '',
            }
          }
          export function exclusiveStep(cmdArgs, options = {}) {
            state.exclusiveCalls.push(cmdArgs)
            const runner = options.runner ?? run
            return Object.assign(() => runner('node', cmdArgs), {
              exclusive: true,
            })
          }
          export function advisoryStep(cmdArgs) {
            state.advisoryCalls.push(cmdArgs)
            return Object.assign(() => run('node', cmdArgs), {
              advisory: true,
            })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/checks/categories.mts') &&
      specifier === './steps.mts'
    ) {
      return { shortCircuit: true, url: 'mock:checks-steps' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  buildCategorySteps,
  buildCoverageCheckSteps,
  buildDependencyCheckSteps,
  buildHookCheckSteps,
  buildQualityCheckSteps,
  buildTypeCheckSteps,
  parseCheckCategory,
} = await import('../../../../.vowen/scripts/checks/categories.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetCalls() {
  mockState.advisoryCalls = []
  mockState.exclusiveCalls = []
  mockState.runCalls = []
}

test('parseCheckCategory returns undefined when --category= is absent', () => {
  assert.equal(parseCheckCategory([]), undefined)
  assert.equal(parseCheckCategory(['--all', '--fix']), undefined)
})

test('parseCheckCategory parses every supported category', () => {
  for (const category of [
    'coverage',
    'deps',
    'hooks',
    'quality',
    'types',
  ] as const) {
    assert.equal(
      parseCheckCategory(['--fix', `--category=${category}`]),
      category,
    )
  }
})

test('parseCheckCategory rejects multiple or unsupported --category flags', () => {
  assert.throws(
    () => parseCheckCategory(['--category=deps', '--category=types']),
    /Invalid check category/,
  )
  assert.throws(
    () => parseCheckCategory(['--category=deps', '--category=deps']),
    /Invalid check category/,
  )
  assert.throws(
    () => parseCheckCategory(['--category=unknown']),
    /Invalid check category/,
  )
  assert.throws(
    () => parseCheckCategory(['--category=']),
    /Invalid check category/,
  )
})

test('buildTypeCheckSteps and buildCategorySteps("types") create exclusive type check step', async () => {
  resetCalls()
  const direct = buildTypeCheckSteps()
  const viaSwitch = buildCategorySteps('types')
  assert.equal(direct.length, 1)
  assert.equal(viaSwitch.length, 1)
  assert.equal(direct[0]?.exclusive, true)
  assert.equal(viaSwitch[0]?.exclusive, true)

  const res = await viaSwitch[0]!()
  assert.equal(res.ok, true)
  assert.deepEqual(mockState.exclusiveCalls, [
    ['.vowen/scripts/type.mts'],
    ['.vowen/scripts/type.mts'],
  ])
  assert.deepEqual(mockState.runCalls, [
    { cmd: 'node', cmdArgs: ['.vowen/scripts/type.mts'] },
  ])
})

test('buildDependencyCheckSteps and buildCategorySteps("deps") invoke all 12 dependency checks', async () => {
  resetCalls()
  const direct = buildDependencyCheckSteps()
  const viaSwitch = buildCategorySteps('deps')
  assert.equal(direct.length, 12)
  assert.equal(viaSwitch.length, 12)

  for (const step of viaSwitch) {
    assert.equal(step.exclusive, undefined)
    assert.equal(step.advisory, undefined)
    const res = await step()
    assert.equal(res.ok, true)
  }

  assert.deepEqual(
    mockState.runCalls.map(c => [c.cmd, ...c.cmdArgs]),
    [
      ['node', '.vowen/scripts/check/workspace-installation.mts'],
      ['node', '.vowen/scripts/check/vowen-soak-exclude-parity.mts'],
      ['node', '.vowen/scripts/check/vowen-pins-are-never-lowered.mts'],
      ['node', '.vowen/scripts/check/baseline-catalog-deps-are-covered.mts'],
      ['node', '.vowen/scripts/check/static-imports-are-declared.mts'],
      ['node', '.vowen/scripts/check/dedup-patches-are-justified.mts'],
      ['node', '.vowen/scripts/check/dependencies-are-deduped.mts'],
      [
        'node',
        '.vowen/scripts/check/dependency-specs-are-registry-or-workspace.mts',
      ],
      ['node', '.vowen/scripts/check/external-tools-are-sorted.mts'],
      ['node', '.vowen/scripts/check/uv-lockfiles-are-current.mts'],
      ['node', '.vowen/scripts/check/skillspector-pin-is-consistent.mts'],
      ['node', '.vowen/scripts/check/vite-is-rolldown-native.mts'],
    ],
  )
})

test('buildHookCheckSteps and buildCategorySteps("hooks") create 7 exclusive hook steps', async () => {
  resetCalls()
  const direct = buildHookCheckSteps()
  const viaSwitch = buildCategorySteps('hooks')
  assert.equal(direct.length, 7)
  assert.equal(viaSwitch.length, 7)

  for (const step of viaSwitch) {
    assert.equal(step.exclusive, true)
    await step()
  }

  assert.deepEqual(
    mockState.runCalls.map(c => c.cmdArgs),
    [
      ['.vowen/scripts/setup/hook-snapshot.mts', '--no-wire'],
      ['.vowen/scripts/check/hook-snapshot-is-wired.mts'],
      ['.vowen/scripts/check/hook-bundle-build-is-clean.mts'],
      ['.vowen/scripts/check/hook-registry-is-current.mts'],
      ['.vowen/scripts/check/dispatch-table-is-current.mts'],
      ['.vowen/scripts/check/dispatch-artifacts-are-rebuilt.mts'],
      ['.vowen/scripts/check/dispatch-matchers-cover-hook-tools.mts'],
    ],
  )
})

test('buildCoverageCheckSteps and buildCategorySteps("coverage") create 6 advisory coverage steps', async () => {
  resetCalls()
  const direct = buildCoverageCheckSteps()
  const viaSwitch = buildCategorySteps('coverage')
  assert.equal(direct.length, 6)
  assert.equal(viaSwitch.length, 6)

  for (const step of viaSwitch) {
    assert.equal(step.advisory, true)
    await step()
  }

  assert.deepEqual(
    mockState.runCalls.map(c => c.cmdArgs),
    [
      ['.vowen/scripts/check/coverage-lanes-are-wired.mts'],
      ['.vowen/scripts/check/coverage-thresholds-are-ratcheted.mts'],
      ['.vowen/scripts/check/added-statements-are-covered.mts'],
      ['.vowen/scripts/check/coverage-config-is-consolidated.mts'],
      ['.vowen/scripts/check/coverage-badge-is-current.mts'],
      ['.vowen/scripts/check/coverage-exclusions-are-documented.mts'],
    ],
  )
})

test('buildQualityCheckSteps and buildCategorySteps("quality") create 13 advisory quality steps', async () => {
  resetCalls()
  const direct = buildQualityCheckSteps()
  const viaSwitch = buildCategorySteps('quality')
  assert.equal(direct.length, 13)
  assert.equal(viaSwitch.length, 13)

  for (const step of viaSwitch) {
    assert.equal(step.advisory, true)
    await step()
  }

  assert.deepEqual(
    mockState.runCalls.map(c => c.cmdArgs),
    [
      ['.vowen/scripts/check/long-doc-sections-are-folded.mts'],
      ['.vowen/scripts/check/source-module-names-are-domain-nouns.mts'],
      ['.vowen/scripts/check/shared-modules-are-named-util.mts'],
      ['.vowen/scripts/check/doc-references-resolve.mts'],
      ['.vowen/scripts/check/pnpm-run-citations-resolve.mts'],
      ['.vowen/scripts/check/docs-file-references-resolve.mts'],
      ['.vowen/scripts/check/skill-delegations-resolve.mts'],
      ['.vowen/scripts/check/mcp-client-configs-are-current.mts'],
      ['.vowen/scripts/check/thin-untracks-are-recoverable.mts', '--quiet'],
      ['.vowen/scripts/gen/llms-txt.mts', '--check', '--quiet'],
      [
        '.vowen/scripts/check/tests-are-mirror-named.mts',
        '--strict',
        '--quiet',
      ],
      ['.vowen/scripts/check/agent/md/fits-the-project-doc-budget.mts'],
      ['.vowen/scripts/check/options-objects-are-last.mts'],
    ],
  )
})
