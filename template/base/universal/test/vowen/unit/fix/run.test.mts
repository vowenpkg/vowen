import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { safeDelete } from '../../../../../../../.vowen/scripts/fs/safe.mts'
import { afterEach, expect, test, vi } from 'vitest'

import {
  executeFixSteps,
  runFix,
} from '../../../../../../../.vowen/scripts/fix/run.mts'
import { parseFixContext } from '../../../../../../../.vowen/scripts/fix/plan.mts'
import type {
  FixContext,
  FixStep,
} from '../../../../../../../.vowen/scripts/fix/plan.mts'

const roots: string[] = []
function rootFixture(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-fix-contract-'))
  roots.push(root)
  return root
}
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await safeDelete(root)
  }
})

function repairSteps(): FixStep[] {
  return [
    {
      id: 'lint:repair',
      phase: 'repair',
      command: { command: 'fixture-lint', args: ['--fix'] },
    },
    {
      id: 'lint:verify',
      phase: 'verify',
      verifies: ['lint:repair'],
      command: { command: 'fixture-lint', args: [] },
    },
  ]
}

test('verifies a recoverable repair failure once against the final state', async () => {
  const run = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(0)
  const receipt = await executeFixSteps(
    parseFixContext('lint', ['--all'], rootFixture()),
    repairSteps(),
    { run },
  )
  expect(receipt.exitCode).toBe(0)
  expect(run).toHaveBeenCalledTimes(2)
  expect(receipt.steps.map(step => step.exitCode)).toEqual([1, 0])
})

test('preserves a remaining verification error', async () => {
  const run = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(3)
  expect(
    (
      await executeFixSteps(
        parseFixContext('lint', ['--all'], rootFixture()),
        repairSteps(),
        { run },
      )
    ).exitCode,
  ).toBe(3)
})

test('capacity failure aborts without being hidden by later successful verification', async () => {
  const run = vi.fn().mockResolvedValue(75)
  expect(
    (
      await executeFixSteps(
        parseFixContext('lint', ['--all'], rootFixture()),
        repairSteps(),
        { run },
      )
    ).exitCode,
  ).toBe(75)
  expect(run).toHaveBeenCalledTimes(1)
})

test('infrastructure exceptions remain fatal even with a matching verifier', async () => {
  const run = vi
    .fn()
    .mockRejectedValue(
      Object.assign(new Error('fixture spawn unavailable'), { code: 'ENOENT' }),
    )
  expect(
    (
      await executeFixSteps(
        parseFixContext('lint', ['--all'], rootFixture()),
        repairSteps(),
        { run },
      )
    ).exitCode,
  ).toBe(1)
  expect(run).toHaveBeenCalledTimes(1)
})

test('all mutations precede verification and failed builds block dependent checks', async () => {
  const steps: FixStep[] = [
    {
      id: 'repo:verify',
      phase: 'verify',
      dependsOn: ['repo:build'],
      command: { command: 'verify', args: [] },
    },
    {
      id: 'repo:build',
      phase: 'build',
      command: { command: 'build', args: [] },
    },
    {
      id: 'repo:repair',
      phase: 'repair',
      command: { command: 'repair', args: [] },
    },
  ]
  const run = vi.fn().mockResolvedValueOnce(0).mockResolvedValueOnce(2)
  const receipt = await executeFixSteps(
    parseFixContext('fix', ['--all'], rootFixture()),
    steps,
    { run },
  )
  expect(receipt.steps.map(step => step.id)).toEqual([
    'repo:repair',
    'repo:build',
  ])
  expect(receipt.exitCode).toBe(2)
})

test('skips a dependent repair after its prerequisite fails while retaining unrelated work', async () => {
  const failed = vi.fn(() => 2)
  const independent = vi.fn(() => 0)
  const steps: FixStep[] = [
    { id: 'repair:failed', phase: 'repair', run: failed },
    {
      dependsOn: ['repair:failed'],
      id: 'generate:blocked',
      phase: 'generate',
      run: () => 0,
    },
    { id: 'repair:independent', phase: 'repair', run: independent },
  ]
  const receipt = await executeFixSteps(
    parseFixContext('fix', ['--all'], rootFixture()),
    steps,
  )
  expect(failed).toHaveBeenCalledTimes(1)
  expect(independent).toHaveBeenCalledTimes(1)
  expect(receipt.steps).toContainEqual(
    expect.objectContaining({
      blockedBy: 'repair:failed',
      id: 'generate:blocked',
      skipped: true,
    }),
  )
})

test('returns structured missing-handler coverage without executing a repair', async () => {
  const run = vi.fn()
  const receipt = await executeFixSteps(
    parseFixContext('fix', ['--all'], rootFixture()),
    [
      {
        id: 'repo:missing-handler',
        missingHandler: {
          checkId: 'fixture-check',
          locations: ['src/fixture.mts:1'],
          reason: 'fixture has no safe repair',
          suggestedHandler: 'scripts/repo/fix/repairs/fixture.mts',
        },
        phase: 'repair',
      },
    ],
    { run },
  )
  expect(receipt.exitCode).toBe(1)
  expect(receipt.missingHandlers).toEqual([
    {
      checkId: 'fixture-check',
      locations: ['src/fixture.mts:1'],
      reason: 'fixture has no safe repair',
      suggestedHandler: 'scripts/repo/fix/repairs/fixture.mts',
    },
  ])
  expect(run).not.toHaveBeenCalled()
})

test('uses one lock and releases it after verification failure', async () => {
  const release = vi.fn()
  const acquire = vi.fn(() => ({ acquired: true as const, release }))
  const save = vi.fn()
  const receipt = await runFix('lint', ['--all'], {
    root: rootFixture(),
    acquire,
    steps: repairSteps,
    run: vi.fn().mockResolvedValue(4),
    save,
  })
  expect(receipt.exitCode).toBe(4)
  expect(acquire).toHaveBeenCalledTimes(1)
  expect(release).toHaveBeenCalledTimes(1)
  expect(save).toHaveBeenCalledTimes(1)
})

test('a broken repository extension releases the lock and remains fatal', async () => {
  const release = vi.fn()
  const error = new Error('fixture extension failed')
  await expect(
    runFix('fix', ['--all'], {
      root: rootFixture(),
      acquire: () => ({ acquired: true, release }),
      steps: () => [],
      repoSteps: async () => {
        throw error
      },
      save: vi.fn(),
    }),
  ).rejects.toBe(error)
  expect(release).toHaveBeenCalledTimes(1)
})

test('dry run is rejected: repairs run unconditionally', async () => {
  expect(() =>
    parseFixContext('fix', ['--all', '--dry-run'], rootFixture()),
  ).toThrow(/Unknown repair option/)
})

test('clean scope does not run a fixer or take a lock', async () => {
  const acquire = vi.fn()
  const receipt = await runFix('fix', [], {
    root: rootFixture(),
    files: [],
    acquire,
  })
  expect(receipt.steps).toEqual([])
  expect(acquire).not.toHaveBeenCalled()
})

test('explicit files preserve the resolved scope without discovering or repairing siblings', async () => {
  const steps = vi.fn((context: FixContext) => {
    expect(context.files).toEqual(['src/selected.mts'])
    expect(context.all).toBe(false)
    return []
  })
  const receipt = await runFix('lint', ['src/selected.mts'], {
    root: rootFixture(),
    steps,
    acquire: () => ({ acquired: true, release() {} }),
    save() {},
  })
  expect(receipt.exitCode).toBe(0)
  expect(steps).toHaveBeenCalledTimes(1)
})
