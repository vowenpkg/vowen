/**
 * @file Unit tests for theme context management. Tests AsyncLocalStorage-based
 *   theme context management for scoped theming:
 *
 *   - getTheme() retrieves the current theme from context
 *   - setTheme() sets the global theme from a name string or a Theme object
 *   - withTheme() runs async functions with a scoped theme, restoring previous on
 *     completion
 *   - withThemeSync() provides synchronous scoped theme execution
 *   - onThemeChange() registers listeners for theme changes with cleanup
 *   - Handles nested theme scopes, rapid theme switches, and listener management
 *     Enables theme isolation across concurrent operations in Socket CLI
 *     tools.
 */

import { beforeEach, describe, expect, it } from 'vitest'

import {
  getTheme,
  onThemeChange,
  setTheme,
  withTheme,
  withThemeSync,
} from '../../../../../../packages/pasta/src/term/themes/context.mts'

import type { Theme } from '../../../../../../packages/pasta/src/term/themes/types.mjs'

describe('themes/context', () => {
  describe('getTheme', () => {
    it('should return a theme object', () => {
      const theme = getTheme()
      expect(theme).toBeDefined()
      expect(theme).toHaveProperty('name')
      expect(theme).toHaveProperty('colors')
    })

    it('should return theme with required properties', () => {
      const theme = getTheme()
      expect(theme.colors).toBeDefined()
      expect(theme.colors.primary).toBeDefined()
      expect(theme.colors.success).toBeDefined()
      expect(theme.colors.error).toBeDefined()
    })
  })

  describe('setTheme', () => {
    beforeEach(() => {
      // Reset to default theme
      setTheme('violet')
    })

    it('should accept theme name', () => {
      setTheme('violet')
      const theme = getTheme()
      expect(theme.name).toBe('violet')
    })

    it('should accept theme object', () => {
      const customTheme = {
        name: 'custom',
        displayName: 'Custom',
        colors: {
          primary: 'blue' as const,
          secondary: 'green' as const,
          success: 'green' as const,
          error: 'red' as const,
          warning: 'yellow' as const,
          info: 'cyan' as const,
          step: 'cyan' as const,
          text: 'white' as const,
          textDim: 'gray' as const,
          link: 'blue' as const,
          prompt: 'cyan' as const,
        },
      }
      setTheme(customTheme)
      const theme = getTheme()
      expect(theme.name).toBe('custom')
    })

    it('should change active theme', () => {
      setTheme('violet')
      expect(getTheme().name).toBe('violet')

      setTheme('sunset')
      expect(getTheme().name).toBe('sunset')
    })
  })

  describe('withTheme', () => {
    beforeEach(() => {
      setTheme('violet')
    })

    it('should run async function with scoped theme', async () => {
      let capturedTheme: string | undefined

      await withTheme('sunset', async () => {
        capturedTheme = getTheme().name
      })

      expect(capturedTheme).toBe('sunset')
    })

    it('should restore previous theme after async completion', async () => {
      setTheme('violet')

      await withTheme('sunset', async () => {
        expect(getTheme().name).toBe('sunset')
      })

      expect(getTheme().name).toBe('violet')
    })

    it('should return the async function result', async () => {
      const result = await withTheme('violet', async () => {
        return 42
      })

      expect(result).toBe(42)
    })

    it('should work with nested async calls', async () => {
      setTheme('violet')

      await withTheme('sunset', async () => {
        expect(getTheme().name).toBe('sunset')

        await withTheme('violet', async () => {
          expect(getTheme().name).toBe('violet')
        })

        expect(getTheme().name).toBe('sunset')
      })

      expect(getTheme().name).toBe('violet')
    })

    it('should handle promises', async () => {
      const result = await withTheme('violet', async () => {
        return await Promise.resolve('test-value')
      })

      expect(result).toBe('test-value')
    })

    it('should accept theme object', async () => {
      const customTheme = {
        name: 'custom',
        displayName: 'Custom',
        colors: {
          primary: 'blue' as const,
          secondary: 'green' as const,
          success: 'green' as const,
          error: 'red' as const,
          warning: 'yellow' as const,
          info: 'cyan' as const,
          step: 'cyan' as const,
          text: 'white' as const,
          textDim: 'gray' as const,
          link: 'blue' as const,
          prompt: 'cyan' as const,
        },
      }

      await withTheme(customTheme, async () => {
        expect(getTheme().name).toBe('custom')
      })
    })
  })

  describe('withThemeSync', () => {
    beforeEach(() => {
      setTheme('violet')
    })

    it('should run sync function with scoped theme', () => {
      let capturedTheme: string | undefined

      withThemeSync('sunset', () => {
        capturedTheme = getTheme().name
      })

      expect(capturedTheme).toBe('sunset')
    })

    it('should restore previous theme after sync completion', () => {
      setTheme('violet')

      withThemeSync('sunset', () => {
        expect(getTheme().name).toBe('sunset')
      })

      expect(getTheme().name).toBe('violet')
    })

    it('should return the sync function result', () => {
      const result = withThemeSync('violet', () => {
        return 'sync-result'
      })

      expect(result).toBe('sync-result')
    })

    it('should work with nested sync calls', () => {
      setTheme('violet')

      withThemeSync('sunset', () => {
        expect(getTheme().name).toBe('sunset')

        withThemeSync('violet', () => {
          expect(getTheme().name).toBe('violet')
        })

        expect(getTheme().name).toBe('sunset')
      })

      expect(getTheme().name).toBe('violet')
    })

    it('should accept theme object', () => {
      const customTheme = {
        name: 'custom-sync',
        displayName: 'Custom Sync',
        colors: {
          primary: 'red' as const,
          secondary: 'blue' as const,
          success: 'green' as const,
          error: 'red' as const,
          warning: 'yellow' as const,
          info: 'cyan' as const,
          step: 'cyan' as const,
          text: 'white' as const,
          textDim: 'gray' as const,
          link: 'blue' as const,
          prompt: 'cyan' as const,
        },
      }

      withThemeSync(customTheme, () => {
        expect(getTheme().name).toBe('custom-sync')
      })
    })
  })

  describe('onThemeChange', () => {
    const unsubscribers: Array<() => void> = []

    beforeEach(() => {
      setTheme('violet')
      // Clean up any leftover listeners
      for (let i = 0, { length } = unsubscribers; i < length; i += 1) {
        unsubscribers[i]!()
      }
      unsubscribers.length = 0
    })

    it('should register theme change listener', () => {
      let callCount = 0
      const unsubscribe = onThemeChange(() => {
        callCount++
      })
      unsubscribers.push(unsubscribe)

      setTheme('sunset')
      expect(callCount).toBeGreaterThanOrEqual(1)

      unsubscribe()
    })

    it('should call listener with new theme', () => {
      let capturedTheme: Theme | undefined
      const unsubscribe = onThemeChange(theme => {
        capturedTheme = theme
      })
      unsubscribers.push(unsubscribe)

      setTheme('sunset')
      expect(capturedTheme).toBeDefined()

      unsubscribe()
    })

    it('should support multiple listeners', () => {
      let count1 = 0
      let count2 = 0

      const unsub1 = onThemeChange(() => {
        count1++
      })
      const unsub2 = onThemeChange(() => {
        count2++
      })
      unsubscribers.push(unsub1, unsub2)

      setTheme('sunset')

      expect(count1).toBeGreaterThanOrEqual(1)
      expect(count2).toBeGreaterThanOrEqual(1)

      unsub1()
      unsub2()
    })

    it('should unsubscribe listener', () => {
      let callCount = 0
      const unsubscribe = onThemeChange(() => {
        callCount++
      })
      unsubscribers.push(unsubscribe)

      setTheme('sunset')
      const countAfterFirst = callCount
      expect(countAfterFirst).toBeGreaterThanOrEqual(1)

      unsubscribe()

      setTheme('violet')
      expect(callCount).toBe(countAfterFirst) // Should not increase
    })
  })

  describe('edge cases', () => {
    beforeEach(() => {
      setTheme('violet')
    })

    it('should handle rapid theme changes', () => {
      setTheme('violet')
      setTheme('sunset')
      setTheme('violet')
      setTheme('sunset')

      expect(getTheme().name).toBe('sunset')
    })

    it('should handle async and sync theme scoping together', async () => {
      setTheme('violet')

      await withTheme('sunset', async () => {
        withThemeSync('violet', () => {
          expect(getTheme().name).toBe('violet')
        })
        expect(getTheme().name).toBe('sunset')
      })

      expect(getTheme().name).toBe('violet')
    })
  })

  describe('unknown-theme fallback', () => {
    it('setTheme falls back to current theme when name is unknown', () => {
      const before = getTheme()
      // @ts-expect-error — exercise the unknown-name branch.
      setTheme('does-not-exist-in-registry')
      expect(getTheme().name).toBe(before.name)
    })

    it('withTheme falls back to current theme when name is unknown', async () => {
      const before = getTheme()
      // @ts-expect-error — exercise the unknown-name branch.
      await withTheme('made-up-theme', async () => {
        expect(getTheme().name).toBe(before.name)
      })
    })

    it('withThemeSync falls back to current theme when name is unknown', () => {
      const before = getTheme()
      // @ts-expect-error — exercise the unknown-name branch.
      withThemeSync('not-a-real-theme', () => {
        expect(getTheme().name).toBe(before.name)
      })
    })
  })
})
