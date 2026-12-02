// MIT licensed. See LICENSE in the generated library.

/**
 * @file Type definitions for the interactive prompt wrappers in
 *   `./prompts`. Config and signature types mirror the vendored @inquirer
 *   prompts — the lazily-required external bundles ship no d.ts, so these are
 *   the published typings consumers compile against.
 */

/**
 * Choice option for select and search prompts.
 *
 * @template Value - Type of the choice value.
 */

/**
 * Context for inquirer prompts. Minimal context interface used by Inquirer
 * prompts. Duplicated from `@inquirer/type` - InquirerContext.
 */

/**
 * Extended context with spinner support. Allows passing a spinner instance to
 * be managed during prompts.
 */

/**
 * Separator for visual grouping in select/checkbox prompts. Creates a
 * non-selectable visual separator line. Duplicated from `@inquirer/select` -
 * Separator. This type definition ensures the Separator type is available in
 * published packages.
 *
 * @example
 *   import { Separator } from './prompts.mjs'
 *
 *   const choices = [
 *     { name: 'Option 1', value: 1 },
 *     new Separator(),
 *     { name: 'Option 2', value: 2 },
 *   ]
 */

/**
 * Theme accepted by prompt configs. `wrapPrompt` routes the value through
 * `createInquirerTheme`, so Vowen theme names, Vowen `Theme` objects, and
 * raw @inquirer theme objects are all valid.
 */

/**
 * Choice option for checkbox prompts. Extends `Choice` with checkbox-only
 * fields mirrored from `@inquirer/checkbox`.
 *
 * @template Value - Type of the choice value.
 */

/**
 * Config for `checkbox`. Mirrors `@inquirer/checkbox` with Vowen theme
 * support.
 *
 * @template Value - Type of the choice values.
 */

/**
 * Config for `confirm`. Mirrors `@inquirer/confirm` with Vowen theme support.
 */

/**
 * Config for `input`. Mirrors `@inquirer/input` with Vowen theme support.
 */

/**
 * Config for `password`. Mirrors `@inquirer/password` with Vowen theme
 * support.
 */

/**
 * Config for `search`. Mirrors `@inquirer/search` with Vowen theme support.
 *
 * @template Value - Type of the choice values.
 */

/**
 * Config for `select`. Mirrors `@inquirer/select` with Vowen theme support.
 *
 * @template Value - Type of the choice values.
 */

// Typed signatures for the wrapped prompts. `wrapPrompt` erases the vendored
// prompt's generics — the lazily-required externals ship no d.ts — so each
// export is asserted back to the real @inquirer call signature. Every prompt
// resolves `undefined` when cancelled: wrapPrompt swallows cancellation.
