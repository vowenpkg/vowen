// MIT licensed. See LICENSE in the generated library.

/**
 * @file Public option / result interfaces for dlx binary operations. Split out
 *   of `dlx/binary.ts` so consumers can import these types without pulling in
 *   the implementation.
 *
 *   - `DlxBinaryOptions` — options for `dlxBinary` / `downloadBinary`
 *   - `DlxBinaryResult` — what `dlxBinary` returns
 *   - `DlxMetadata` — on-disk metadata schema for a cached binary
 */

/**
 * Metadata structure for cached binaries (.dlx-metadata.json). ONE schema
 * shared by the TypeScript `dlxBinary` path and the C++ stub extractor, so a
 * field added on one side has to land on the other or the two disagree about
 * the same file.
 *
 * Two fields are not self-describing: `cache_key` is the first 16 characters
 * of the SHA-512 hash and matches the cache directory's own name, and
 * `integrity` is an npm-style SRI hash (`sha512-<base64>`). Timestamps are Unix
 * milliseconds.
 *
 * @example
 *   // .dlx-metadata.json
 *   {
 *   "version": "1.0.0",
 *   "cache_key": "a1b2c3d4e5f67890",
 *   "timestamp": 1730332800000,
 *   "integrity": "sha512-abc123base64...",
 *   "size": 15000000,
 *   "source": { "type": "download", "url": "https://example.com/binary" },
 *   "update_check": {
 *   "last_check": 1730332800000,
 *   "last_notification": 1730246400000,
 *   "latest_known": "2.1.0"
 *   }
 *   }
 *
 * @internal This interface documents the metadata file format.
 */
