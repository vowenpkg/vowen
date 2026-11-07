// MIT licensed. See LICENSE.vowen and provenance.json in the generated library.

/**
 * @file Npm CLI flag predicates. Each predicate identifies whether a single
 *   argv entry matches a specific npm flag family. They're side-effect-free
 *   pure functions marked `@__NO_SIDE_EFFECTS__` so bundlers can tree-shake
 *   unused predicates out of consumer bundles.
 */

/**
 * Check if a command argument is an npm audit flag.
 *
 * @example
 *   ;```typescript
 *   isNpmAuditFlag('--no-audit') // true
 *   isNpmAuditFlag('--audit') // true
 *   isNpmAuditFlag('--save') // false
 *   ```
 */
function isNpmAuditFlag(cmdArg        )          {
  // Matches `--audit`, `--no-audit`, and either with an `=<value>` suffix.
  return /^--(?:no-)?audit(?:=.*)?$/.test(cmdArg)
}

/**
 * Check if a command argument is an npm fund flag.
 *
 * @example
 *   ;```typescript
 *   isNpmFundFlag('--no-fund') // true
 *   isNpmFundFlag('--fund') // true
 *   isNpmFundFlag('--save') // false
 *   ```
 */
function isNpmFundFlag(cmdArg        )          {
  // Matches `--fund`, `--no-fund`, and either with an `=<value>` suffix.
  return /^--(?:no-)?fund(?:=.*)?$/.test(cmdArg)
}

/**
 * Check if a command argument is an npm loglevel flag.
 *
 * @example
 *   ;```typescript
 *   isNpmLoglevelFlag('--loglevel') // true
 *   isNpmLoglevelFlag('--silent') // true
 *   isNpmLoglevelFlag('-s') // true
 *   isNpmLoglevelFlag('--save') // false
 *   ```
 */
function isNpmLoglevelFlag(cmdArg        )          {
  // https://docs.npmjs.com/cli/v11/using-npm/logging#setting-log-levels
  if (/^--loglevel(?:=.*)?$/.test(cmdArg)) {
    return true
  }
  if (/^--(?:error|info|quiet|silent|verbose|warn)$/.test(cmdArg)) {
    return true
  }
  return /^-(?:d|dd|ddd|q|s|v)$/.test(cmdArg)
}

/**
 * Check if a command argument is an npm node-options flag.
 *
 * @example
 *   ;```typescript
 *   isNpmNodeOptionsFlag('--node-options') // true
 *   isNpmNodeOptionsFlag('--node-options=--max-old-space-size=4096') // true
 *   isNpmNodeOptionsFlag('--save') // false
 *   ```
 */
function isNpmNodeOptionsFlag(cmdArg        )          {
  // https://docs.npmjs.com/cli/v9/using-npm/config#node-options
  return /^--node-options(?:=.*)?$/.test(cmdArg)
}

/**
 * Check if a command argument is an npm progress flag.
 *
 * @example
 *   ;```typescript
 *   isNpmProgressFlag('--no-progress') // true
 *   isNpmProgressFlag('--progress') // true
 *   isNpmProgressFlag('--save') // false
 *   ```
 */
function isNpmProgressFlag(cmdArg        )          {
  // Matches `--progress`, `--no-progress`, and either with an `=<value>` suffix.
  return /^--(?:no-)?progress(?:=.*)?$/.test(cmdArg)
}
