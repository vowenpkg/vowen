// MIT licensed. See LICENSE in the generated library.

/**
 * @file Public types for GitHub release download utilities.
 */

/**
 * Pattern for matching release assets. Can be either:
 *
 * - A string with glob pattern syntax
 * - A RegExp for complex patterns
 *
 * String patterns support full glob syntax via picomatch. Examples:
 *
 * - Simple wildcard: yoga-sync-*.mjs matches yoga-sync-abc123.mjs
 * - Complex: models-*.tar.gz matches models-2024-01-15.tar.gz
 * - Prefix wildcard: *-models.tar.gz matches foo-models.tar.gz
 * - Suffix wildcard: yoga-* matches yoga-layout
 * - Brace expansion: {yoga,models}-*.{mjs,js} matches yoga-abc.mjs or
 *   models-xyz.js
 */

/**
 * Configuration for downloading a GitHub release.
 */

/**
 * Configuration for repository access.
 */
