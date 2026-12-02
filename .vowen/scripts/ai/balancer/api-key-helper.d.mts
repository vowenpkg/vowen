// Types for the dep-0 apiKeyHelper payload script.
//
// The script stays plain `.mjs` with no build step, because Claude Code spawns
// it with no guaranteed node_modules at the moment OAuth has expired. This
// declaration lets the `.mts` test import its predicate without the script
// gaining a compile step it cannot afford.

/**
 * Whether `value` is usable AS the Anthropic API key, byte for byte.
 *
 * Rejects rather than repairs: padding, an embedded newline, an over-long
 * value, or a non-string all answer false, and the caller treats that the same
 * as holding no key at all.
 */
export declare function looksLikeKey(value: unknown): boolean
