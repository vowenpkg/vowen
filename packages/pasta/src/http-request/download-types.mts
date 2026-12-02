// MIT licensed. See LICENSE in the generated library.

/**
 * @file Types for HTTP download + checksum-fetch operations. Split out of
 *   `http-request/types.ts` for size hygiene.
 *
 *   - `HttpDownloadOptions` / `HttpDownloadResult` — file-download surface
 *   - `ChecksumFile` / `FetchChecksumFileOptions` — checksum-file helpers
 */

/**
 * Injectable destination stream used for direct-to-filesystem transforms.
 */

/**
 * Configuration options for file downloads.
 */

/**
 * Result of a successful file download.
 */

/**
 * Map of filenames to SRI integrity strings (`sha256-<base64>=`). Returned by
 * `parseChecksumFile` / `fetchChecksumFile`. Pass through `parseHash(x).hex`
 * to feed `httpDownload({ sha256 })`, or pass the SRI string directly to
 * consumers that accept SRI.
 *
 * @example
 *   ;```ts
 *   const sums: ChecksumFile = {
 *     'file.zip': 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
 *     'other.tar.gz': 'sha256-...',
 *   }
 *   ```
 */

/**
 * Options for fetching a checksum file from a URL.
 */
