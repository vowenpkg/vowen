import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  toShimmerColor,
  withSpinner,
  withSpinnerRestore,
  withSpinnerSync,
} from '../../../packages/pasta/src/spinner/with.mts'

afterEach(() => vi.restoreAllMocks())

function spinnerFixture(
  shimmerState: unknown = undefined,
  startsSpinning = true,
) {
  const events: unknown[] = []
  const spinner = {
    color: [1, 2, 3],
    shimmerState,
    isSpinning: false,
    start(message?: string) {
      this.isSpinning = startsSpinning
      events.push(['start', message])
    },
    stop() {
      this.isSpinning = false
      events.push(['stop'])
    },
    setShimmer: vi.fn(config => {
      events.push(['shimmer', config])
    }),
    updateShimmer: vi.fn(config => {
      events.push(['update', config])
    }),
    disableShimmer: vi.fn(() => {
      events.push(['disable'])
    }),
  }
  return { spinner, events }
}

it('resolves saved shimmer colors without changing caller-owned RGB values', () => {
  const rgb = [3, 4, 5]
  const palette = [rgb, [6, 7, 8]]
  expect(toShimmerColor('inherit')).toBeUndefined()
  expect(toShimmerColor('red')).toEqual([255, 0, 0])
  expect(toShimmerColor(rgb)).toBe(rgb)
  expect(toShimmerColor(palette)).toBe(palette)
})

describe.each([
  { name: 'async', run: withSpinner },
  { name: 'sync', run: withSpinnerSync },
])('$name spinner lifecycle', ({ run }) => {
  it('returns the operation value when no spinner is supplied', async () => {
    const result = { complete: true }
    expect(await run({ operation: () => result })).toBe(result)
  })

  it('starts before work and stops before returning the same result', async () => {
    const write = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true)
    const { spinner, events } = spinnerFixture()
    const result = { value: 42 }
    expect(
      await run({
        message: 'working',
        spinner,
        operation: () => {
          events.push(['work'])
          return result
        },
      }),
    ).toBe(result)
    expect(events).toEqual([['start', 'working'], ['work'], ['stop']])
    expect(spinner.isSpinning).toBe(false)
    if (run === withSpinner) {
      expect(write).toHaveBeenCalledWith('\r\x1B[2K')
    }
  })

  it('restores temporary color and direction overrides after a failure', async () => {
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const saved = {
      color: 'inherit',
      direction: 'left',
      preset: 'pulse',
      cadence: 'continuous',
      speed: 4,
    }
    const { spinner, events } = spinnerFixture(saved)
    const savedColor = spinner.color
    const failure = new Error('operation failed')
    try {
      await run({
        spinner,
        message: 'pending',
        withOptions: { color: 'red', shimmer: 'right' },
        operation: () => {
          expect(spinner.color).toEqual([255, 0, 0])
          expect(spinner.updateShimmer).toHaveBeenCalledWith({ dir: 'right' })
          throw failure
        },
      })
      throw new Error('operation should have failed')
    } catch (error) {
      expect(error).toBe(failure)
    }
    expect(spinner.color).toBe(savedColor)
    expect(spinner.setShimmer).toHaveBeenLastCalledWith({
      color: undefined,
      dir: 'left',
      preset: 'pulse',
      speed: 4,
    })
    expect(events.some(event => (event as unknown[])[0] === 'stop')).toBe(true)
  })

  it('restores a noncontinuous shimmer without adding a speed override', async () => {
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const { spinner } = spinnerFixture({
      color: [9, 8, 7],
      direction: 'right',
      preset: 'wave',
      cadence: 'step',
    })
    const temporary = { color: [1, 1, 1], dir: 'left' }
    expect(
      await run({
        spinner,
        withOptions: { shimmer: temporary },
        operation: () => 5,
      }),
    ).toBe(5)
    expect(spinner.setShimmer).toHaveBeenNthCalledWith(1, temporary)
    expect(spinner.setShimmer).toHaveBeenLastCalledWith({
      color: [9, 8, 7],
      dir: 'right',
      preset: 'wave',
    })
  })

  it('disables a temporary shimmer when there was no prior shimmer', async () => {
    const { spinner } = spinnerFixture(undefined, false)
    const write = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true)
    expect(
      await run({
        spinner,
        withOptions: { shimmer: { dir: 'left' } },
        operation: () => 8,
      }),
    ).toBe(8)
    expect(spinner.disableShimmer).toHaveBeenCalledTimes(1)
    expect(write).not.toHaveBeenCalled()
  })
})

it.each([
  { supplied: false, wasSpinning: false, expectedStarts: 0 },
  { supplied: false, wasSpinning: true, expectedStarts: 0 },
  { supplied: true, wasSpinning: false, expectedStarts: 0 },
  { supplied: true, wasSpinning: true, expectedStarts: 1 },
])(
  'restarts an interrupted spinner only if it was running %#',
  async ({ supplied, wasSpinning, expectedStarts }) => {
    const { spinner, events } = spinnerFixture()
    expect(
      await withSpinnerRestore({
        spinner: supplied ? spinner : undefined,
        wasSpinning,
        operation: async () => 9,
      }),
    ).toBe(9)
    expect(events).toHaveLength(expectedStarts)
  },
)

it('restarts the previous spinner before propagating an operation failure', async () => {
  const { spinner, events } = spinnerFixture()
  const failure = new Error('restore on failure')
  await expect(
    withSpinnerRestore({
      spinner,
      wasSpinning: true,
      operation: async () => {
        throw failure
      },
    }),
  ).rejects.toBe(failure)
  expect(events).toEqual([['start', undefined]])
})
