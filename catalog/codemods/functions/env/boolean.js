// MIT licensed. See LICENSE.vowen and provenance.json in the generated library.

/**
 * @file `envAsBoolean` — coerce an env-var-shaped value into a boolean via an
 *   options bag (`defaultValue`, `trim`). Truthy vocabulary is `'1'` /
 *   `'true'` / `'yes'` case-insensitively after optional trim.
 */

                                                      

/**
 * Convert an environment variable value to a boolean.
 *
 * @example
 *   ;```typescript
 *   import { envAsBoolean } from '@vowen/utilities/env/boolean'
 *
 *   envAsBoolean('true') // true
 *   envAsBoolean('1') // true
 *   envAsBoolean('yes') // true
 *   envAsBoolean('  true  ') // true (trimmed)
 *   envAsBoolean('  true  ', { trim: false }) // false (strict)
 *   envAsBoolean(undefined) // false
 *   envAsBoolean(undefined, { defaultValue: true }) // true
 *   ```
 *
 * @param value - The value to convert.
 * @param options - Options bag: `defaultValue`, `trim`.
 *
 * @returns `true` if value is '1', 'true', or 'yes' (case-insensitive), `false`
 *   otherwise.
 */
function envAsBoolean(
  value         ,
  options                                  ,
)          {
  const { defaultValue = false, trim = true } = {
    __proto__: null,
    ...options,
  }                       
  if (typeof value === 'string') {
    const candidate = trim ? value.trim() : value
    if (!candidate) {
      return !!defaultValue
    }
    const lower = candidate.toLowerCase()
    return lower === '1' || lower === 'true' || lower === 'yes'
  }
  if (value === null || value === undefined) {
    return !!defaultValue
  }
  return !!value
}
