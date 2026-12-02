import process from 'node:process'
import { afterEach, expect, it, vi } from 'vitest'

const warnings = vi.hoisted(() => ({ emitWarning: vi.fn() }))
vi.mock(import('../../../packages/pasta/src/node/process.mts'), () => ({
  getNodeProcess: () => warnings,
}))
import {
  restoreWarnings,
  setupSuppression,
  suppressWarningType,
  withSuppressedWarnings,
} from '../../../packages/pasta/src/events/warning/suppress.mts'

afterEach(() => {
  restoreWarnings()
  warnings.emitWarning.mockReset()
})

it('forwards unsuppressed values and arguments with the process receiver and restores the original once', () => {
  const original = warnings.emitWarning
  setupSuppression()
  const wrapper = warnings.emitWarning
  setupSuppression()
  expect(warnings.emitWarning).toBe(wrapper)
  suppressWarningType('QuietWarning')
  warnings.emitWarning('prefix QuietWarning suffix')
  warnings.emitWarning(
    Object.assign(new Error('quiet'), { name: 'QuietWarning' }),
  )
  expect(original).not.toHaveBeenCalled()
  const ordinary = new Error('visible')
  const unnamed = { message: 'visible' }
  for (const value of ['visible', ordinary, unnamed, null, 7]) {
    warnings.emitWarning(value, 'Warning', 'VOWEN001')
  }
  expect(original.mock.calls).toEqual(
    ['visible', ordinary, unnamed, null, 7].map(value => [
      value,
      'Warning',
      'VOWEN001',
    ]),
  )
  expect(original.mock.contexts).toEqual([
    process,
    process,
    process,
    process,
    process,
  ])
  restoreWarnings()
  expect(warnings.emitWarning).toBe(original)
  restoreWarnings()
  expect(warnings.emitWarning).toBe(original)
})

it('nested suppression preserves existing types and removes temporary types even after a throw', async () => {
  const original = warnings.emitWarning
  suppressWarningType('PersistentWarning')
  expect(
    await withSuppressedWarnings('PersistentWarning', async () => 42),
  ).toBe(42)
  warnings.emitWarning('PersistentWarning')
  expect(original).not.toHaveBeenCalled()
  const failure = new Error('callback failure')
  await expect(
    withSuppressedWarnings('TemporaryWarning', async () => {
      throw failure
    }),
  ).rejects.toBe(failure)
  warnings.emitWarning('TemporaryWarning')
  warnings.emitWarning('PersistentWarning')
  expect(original.mock.calls).toEqual([['TemporaryWarning']])
})
