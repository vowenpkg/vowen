// MIT licensed. See LICENSE in the generated library.

/**
 * @file Constructor-options parsing for the `Logger` class. Pulls the
 *   options-shape inspection (null-prototype clone, original-stdout capture,
 *   theme-name-or-object resolution) out of `./node` so the class constructor
 *   stays a thin shell over `parseLoggerOptions`. Returns a normalized
 *   `ParsedLoggerOptions`; the constructor copies the fields onto its private
 *   slots.
 */

import { THEMES } from '../term/themes/presets.mjs'

/**
 * The normalized result of inspecting the first `Logger` constructor argument.
 */

/**
 * Parse the first `Logger` constructor argument into normalized option slots.
 *
 * A `theme` string is resolved against `THEMES`, where an unknown name yields
 * no theme; a `theme` object is used directly. When the first argument is not
 * an object, every slot defaults: empty null-prototype options, no stdout, and
 * no theme.
 *
 * @param args - The raw `Logger` constructor arguments.
 */
export function parseLoggerOptions(args) {
  const options = args[0]
  if (typeof options !== 'object' || options === null) {
    return {
      options: { __proto__: null },
      originalStdout: undefined,
      theme: undefined,
    }
  }
  const originalStdout = options.stdout
  const themeOption = options.theme
  let theme
  if (typeof themeOption === 'string') {
    theme = THEMES[themeOption] ?? undefined
  } else if (themeOption) {
    theme = themeOption
  }
  return {
    options: { __proto__: null, ...options },
    originalStdout,
    theme,
  }
}
