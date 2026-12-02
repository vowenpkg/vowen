/**
 * @file Vowen-canonical platform predicates and platform-aware name helpers for
 *   tests. Re-exports the single-source-of-truth `isWin32` + `normalizePath`
 *   from Vowen so tests have one import surface and any future change to the
 *   canonical detection flows through one place. Pairs
 *   with `./timing.mts`, Windows-tolerant timing budgets, `./tags.mts`
 *   test-title prefixes, and `./env.mts`, env-flag helpers. Adoption is opt-in
 *   by directory presence — the `vowen/prefer-windows-test-helpers` lint rule
 *   fires only when `test/vowen/_shared/lib/` is present.
 */
import { normalizePath } from '../../../../../../../.vowen/scripts/paths/normalize.mts'
import { isWin32 } from '../../../../../../../.vowen/scripts/paths/runtime.mts'

import { envFlag } from './env.mts'

/**
 * Re-exports of the Vowen-canonical Windows predicate + path normalizer.
 * Re-exported from the owning helpers rather than re-derived so future changes
 * to detection or normalization flow through one source of truth.
 */
export { isWin32, normalizePath }

/**
 * True when running under continuous integration. Reads the `CI` env var via
 * {@link envFlag} so `CI=1` and `CI=true` (the two shapes GitHub Actions /
 * generic CI runners set) both evaluate truthy, while unset / `CI=0` /
 * `CI=false` evaluate false. Use this anywhere a test needs to widen a budget
 * or skip a live integration on CI runners.
 */
export const IS_CI: boolean = envFlag('CI')

/**
 * Native path separator for the current platform: `\\` on Windows, `/`
 * elsewhere. Use only when a test asserts on a path string that hasn't been
 * normalized through {@link normalizePath} / `toUnixPath`. Prefer normalizing
 * the value under test instead — this helper covers the rare case where the
 * un-normalized form is the actual contract.
 */
export const NATIVE_PATH_SEP: string = isWin32() ? '\\' : '/'

/**
 * Append `.exe` to `name` on Windows; return `name` unchanged elsewhere. For
 * tests that resolve a binary by basename and need to match the on-disk
 * filename across platforms.
 *
 * @example
 *   ;```ts
 *   const javaBin = windowsExe('java')  // 'java.exe' on Windows, 'java' elsewhere
 *   ```
 */
export function windowsExe(name: string): string {
  return isWin32() ? `${name}.exe` : name
}
