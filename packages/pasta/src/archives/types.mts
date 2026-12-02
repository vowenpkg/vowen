// MIT licensed. See LICENSE in the generated library.

/**
 * @file Public type surface for `archives/*` modules — the `ArchiveFormat`
 *   union, the `ExtractOptions` security-limit record, and the three default
 *   limits that record documents. No imports and no side effects, which is
 *   load-bearing: `npm/registry/tarball/shared` reads the defaults from here
 *   on the BROWSER path, and the sibling `archives/shared` cannot serve them
 *   because it also owns the tar-fs / `node:fs` accessors.
 */

/**
 * Archive format type.
 */

/**
 * Maximum number of entries extracted from one archive, 100,000. Guards
 * against an inode-exhaustion DoS.
 */
export const DEFAULT_MAX_ENTRIES = 100_000

/**
 * Maximum size of a single extracted file, 100MB.
 */
export const DEFAULT_MAX_FILE_SIZE = 100 * 1024 * 1024

/**
 * Maximum total extracted size across an archive, 1GB.
 */
export const DEFAULT_MAX_TOTAL_SIZE = 1024 * 1024 * 1024

/**
 * Options for archive extraction.
 */
