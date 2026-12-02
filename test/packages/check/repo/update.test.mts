import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  runUpdateStages,
  validateUpdateStages,
} from '../../../../packages/check/repo/update.mts'

const stages = ['dependencies', 'vowen'].map(name => ({
  name,
  gate: [['gate', name]],
  apply: [['apply', name]],
  verify: [['verify', name]],
}))

test('all update gates run before updates, then each category verifies before continuing', () => {
  const calls: string[] = []
  assert.equal(
    runUpdateStages(stages, (_commands, label) => {
      calls.push(label)
      return 0
    }),
    0,
  )
  assert.deepEqual(calls, [
    'dependencies: gate',
    'vowen: gate',
    'dependencies: apply',
    'dependencies: verify',
    'vowen: apply',
    'vowen: verify',
  ])
})

for (const failure of [
  'vowen: gate',
  'dependencies: apply',
  'dependencies: verify',
]) {
  test(`update stops after ${failure} without skipping its failure`, () => {
    const calls: string[] = []
    assert.equal(
      runUpdateStages(stages, (_commands, label) => {
        calls.push(label)
        return label === failure ? 7 : 0
      }),
      7,
    )
    assert.equal(calls.at(-1), failure)
    assert.ok(!calls.includes('vowen: apply'))
  })
}

test('dry run executes only gates; missing policy fails before executing anything', () => {
  const calls: string[] = []
  assert.equal(
    runUpdateStages(
      stages,
      (_commands, label) => {
        calls.push(label)
        return 0
      },
      true,
    ),
    0,
  )
  assert.deepEqual(calls, ['dependencies: gate', 'vowen: gate'])
  assert.throws(
    () =>
      runUpdateStages([{ ...stages[0]!, gate: [] }], () =>
        assert.fail('must not run'),
      ),
    /Configure dependencies.gate/,
  )
  assert.throws(() => validateUpdateStages([]), /Configure updateStages/)
  assert.throws(() => validateUpdateStages([stages[0]!, stages[0]!]), /unique/)
})
