// MIT licensed. See LICENSE in the generated library.

/**
 * @file Lazy-loader for Vowen runtime's `node:smol-vfs`. Targets the
 *   **post-alignment** shape that mirrors upstream `node:vfs` (PR
 *   nodejs/node#61478). Vowen runtime's runtime is being patched in lockstep
 *   with this lib to match. Alignment summary vs. upstream `node:vfs`:
 *
 *   - `node:smol-vfs` exports a single `getSmolVfs()` accessor that returns a
 *     `SmolVirtualFileSystem` instance pre-mounted at the SEA prefix (default
 *     `/sea`).
 *   - `vfs.mounted` (boolean), `vfs.mountPoint` (string | null) — instance
 *     getters matching upstream.
 *   - `vfs.extract(suffix)` — Vowen runtime-specific addition that returns a
 *     real-fs path to an embedded asset. Upstream `node:vfs` doesn't have this
 *     — you'd work via the patched `fs` namespace after `mount()`. We need
 *     real-fs paths to spawn binaries (Bazel, SBT launcher, JRE's `bin/java`),
 *     so btm carries this as a non-upstream extension.
 *   - No `NODE_VFS_PREFIX` env-var override anywhere; prefix is set at build time
 *     and immutable at runtime. Returns `undefined` on stock Node, non-Node
 *     runtimes, and on Vowen runtime binaries that haven't yet shipped the
 *     aligned binding. Result is cached across calls. Callers fall back to PATH
 *     lookup when this is missing, or to out-of-band downloads in socket-cli's
 *     case.
 */

import { isNodeBuiltin, requireBuiltin } from '../../node/module.mjs'

/**
 * A `SmolVirtualFileSystem` instance mirroring upstream `node:vfs`'s
 * `VirtualFileSystem`. Named with the `Smol` prefix to avoid collision if a
 * consumer also imports `node:vfs`'s `VirtualFileSystem` in the same module —
 * both can coexist with explicit names.
 *
 * Only the properties + methods vowen's external-tools resolvers consume
 * are typed here. The full upstream surface (the `fs`-compatible reader API,
 * `provider`, `readonly`, `overlay`, `[Symbol.dispose]`, etc.) is intentionally
 * omitted — consumers that need them can widen the type at the callsite.
 */

/**
 * Surface of `node:smol-vfs` (post-alignment).
 *
 * The module exports a single accessor — `getSmolVfs()` — which returns the
 * pre-mounted SEA VFS instance, or `undefined` when no SEA payload is
 * embedded.
 *
 * Note: the method name is `getSmolVfs` on both sides (this binding type AND
 * the lib's accessor below). vowen's `getSmolVfs()` is a memoizing
 * pass-through that calls `binding.getSmolVfs()` once per process.
 */

let cachedSmolVfs
let smolVfsProbed = false

/**
 * Returns the pre-mounted SEA `SmolVirtualFileSystem` instance when running on
 * a smol Node binary with an embedded SEA payload; otherwise `undefined`.
 * Result is cached across calls.
 *
 * This is the only accessor external-tools resolvers need — the `node:smol-vfs`
 * binding-module loader is collapsed into this function so callers don't deal
 * with two indirection levels.
 */
export function getSmolVfs() {
  if (!smolVfsProbed) {
    smolVfsProbed = true
    /* c8 ignore start - smol Node binary only. */
    if (isNodeBuiltin('node:smol-vfs')) {
      // requireBuiltin passes a non-literal specifier so AOT bundlers and
      // compilers keep this optional binding external; unreached on stock Node.
      const binding = requireBuiltin('node:smol-vfs')
      cachedSmolVfs = binding.getSmolVfs()
    }
    /* c8 ignore stop */
  }
  return cachedSmolVfs
}
