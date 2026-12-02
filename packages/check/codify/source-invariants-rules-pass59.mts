/**
 * @file Pass 59 (Loops 1,161–1,180) authored-source Code-is-Law invariants:
 *   empty `Uint8Array(0)` method folds & dead callbacks, empty-string
 *   `charCodeAt`/`localeCompare`/`isWellFormed`/`toWellFormed`, empty
 *   `Array.from`/`new Set`/`new Map` collection folds, and
 *   `Number.isInteger(Number.*_INFINITY)`.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass59SourceInvariantRuleId =
  | 'no-uint8array-empty-every-some'
  | 'no-uint8array-empty-slice'
  | 'no-uint8array-empty-join'
  | 'no-uint8array-empty-tostring'
  | 'no-uint8array-empty-length'
  | 'no-uint8array-empty-byteoffset'
  | 'no-uint8array-empty-find'
  | 'no-uint8array-empty-filter-map'
  | 'no-string-empty-charcodeat'
  | 'no-uint8array-empty-search'
  | 'no-uint8array-empty-reorder'
  | 'no-uint8array-empty-fill'
  | 'no-string-empty-localecompare-self'
  | 'no-string-empty-iswellformed'
  | 'no-string-empty-towellformed'
  | 'no-new-map-from-empty-set'
  | 'no-array-from-empty-u8'
  | 'no-new-set-from-empty-map'
  | 'no-new-set-from-empty-u8'
  | 'no-number-isinteger-number-infinity'

export interface Pass59SourceInvariantRule {
  readonly id: Pass59SourceInvariantRuleId
  readonly category: SourceInvariantCategory
  readonly pattern: RegExp
  readonly message: string
  readonly target: SourceInvariantTarget
  readonly matchComments: boolean
  readonly allowCommentInside: boolean
  readonly allowStringStart: boolean
  readonly autoFixable: boolean
  readonly fileFilter: ((relPath: string) => boolean) | undefined
}

function defPass59Rule(
  id: Pass59SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
  allowStringStart = false,
): Pass59SourceInvariantRule {
  // Identical property order and defaults as defRule() to preserve monomorphic V8 hidden classes.
  return {
    id,
    category,
    pattern,
    message,
    target,
    matchComments: false,
    allowCommentInside: false,
    allowStringStart,
    autoFixable,
    fileFilter: undefined,
  }
}

export const PASS59_SOURCE_INVARIANT_RULES: readonly Pass59SourceInvariantRule[] =
  [
    defPass59Rule(
      'no-uint8array-empty-every-some',
      'v8-perf',
      /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.(?:every|some)\s*\(/u,
      'Calling `.every()` / `.some()` on empty `new Uint8Array(0)` is vacuously constant.',
    ),
    defPass59Rule(
      'no-uint8array-empty-slice',
      'v8-perf',
      /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.slice\s*\(\s*\)/u,
      'Use `new Uint8Array(0)` directly instead of `new Uint8Array(0).slice()`.',
      'code',
      true,
    ),
    defPass59Rule(
      'no-uint8array-empty-join',
      'v8-perf',
      /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.join\s*\(\s*\)/u,
      "`new Uint8Array(0).join()` always returns `''`.",
      'code',
      true,
    ),
    defPass59Rule(
      'no-uint8array-empty-tostring',
      'v8-perf',
      /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.toString\s*\(\s*\)/u,
      "`new Uint8Array(0).toString()` always returns `''`.",
      'code',
      true,
    ),
    defPass59Rule(
      'no-uint8array-empty-length',
      'v8-perf',
      /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.length\b/u,
      '`new Uint8Array(0).length` is always constant `0`.',
      'code',
      true,
    ),
    defPass59Rule(
      'no-uint8array-empty-byteoffset',
      'v8-perf',
      /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.byteOffset\b/u,
      '`new Uint8Array(0).byteOffset` is always constant `0`.',
      'code',
      true,
    ),
    defPass59Rule(
      'no-uint8array-empty-find',
      'v8-perf',
      /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.(?:find|findIndex|findLast|findLastIndex)\s*\(/u,
      'Searching empty `new Uint8Array(0)` always returns `undefined` or `-1`.',
    ),
    defPass59Rule(
      'no-uint8array-empty-filter-map',
      'v8-perf',
      /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.(?:filter|map)\s*\(/u,
      'Mapping or filtering empty `new Uint8Array(0)` runs zero iterations.',
    ),
    defPass59Rule(
      'no-string-empty-charcodeat',
      'error-hygiene',
      /['"]['"]\.charCodeAt\s*\(\s*\d+\s*\)/u,
      "`''.charCodeAt(n)` always evaluates to `NaN`.",
      'code-with-strings',
      false,
      true,
    ),
    defPass59Rule(
      'no-uint8array-empty-search',
      'v8-perf',
      /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.(?:indexOf|lastIndexOf|includes)\s*\(/u,
      'Searching empty `new Uint8Array(0)` always returns `-1` or `false`.',
    ),
    defPass59Rule(
      'no-uint8array-empty-reorder',
      'v8-perf',
      /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.(?:toReversed|toSorted)\s*\(\s*\)/u,
      'Use `new Uint8Array(0)` directly instead of `.toReversed()` / `.toSorted()` on an empty view.',
      'code',
      true,
    ),
    defPass59Rule(
      'no-uint8array-empty-fill',
      'v8-perf',
      /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.fill\s*\(/u,
      'Calling `.fill()` on empty `new Uint8Array(0)` is always a no-op.',
    ),
    defPass59Rule(
      'no-string-empty-localecompare-self',
      'v8-perf',
      /['"]['"]\.localeCompare\s*\(\s*['"]['"]\s*\)/u,
      "`''.localeCompare('')` always returns `0`.",
      'code-with-strings',
      true,
      true,
    ),
    defPass59Rule(
      'no-string-empty-iswellformed',
      'v8-perf',
      /['"]['"]\.isWellFormed\s*\(\s*\)/u,
      "`''.isWellFormed()` always returns `true`.",
      'code-with-strings',
      true,
      true,
    ),
    defPass59Rule(
      'no-string-empty-towellformed',
      'v8-perf',
      /['"]['"]\.toWellFormed\s*\(\s*\)/u,
      "`''.toWellFormed()` always returns `''`.",
      'code-with-strings',
      true,
      true,
    ),
    defPass59Rule(
      'no-new-map-from-empty-set',
      'v8-perf',
      /\bnew\s+Map\s*\(\s*new\s+Set\s*\(\s*\)\s*\)/u,
      'Use `new Map()` instead of `new Map(new Set())`.',
      'code',
      true,
    ),
    defPass59Rule(
      'no-array-from-empty-u8',
      'v8-perf',
      /\bArray\.from\s*\(\s*new\s+Uint8Array\s*\(\s*0\s*\)\s*\)/u,
      '`Array.from(new Uint8Array(0))` always allocates an empty `[]`.',
      'code',
      true,
    ),
    defPass59Rule(
      'no-new-set-from-empty-map',
      'v8-perf',
      /\bnew\s+Set\s*\(\s*new\s+Map\s*\(\s*\)\s*\)/u,
      'Use `new Set()` instead of `new Set(new Map())`.',
      'code',
      true,
    ),
    defPass59Rule(
      'no-new-set-from-empty-u8',
      'v8-perf',
      /\bnew\s+Set\s*\(\s*new\s+Uint8Array\s*\(\s*0\s*\)\s*\)/u,
      'Use `new Set()` instead of `new Set(new Uint8Array(0))`.',
      'code',
      true,
    ),
    defPass59Rule(
      'no-number-isinteger-number-infinity',
      'v8-perf',
      /\bNumber\.(?:isInteger|isSafeInteger)\s*\(\s*Number\.(?:POSITIVE|NEGATIVE)_INFINITY\s*\)/u,
      '`Number.isInteger`/`isSafeInteger(Number.*_INFINITY)` always returns `false`.',
      'code',
      true,
    ),
  ] as const

export const PASS59_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass59SourceInvariantRuleId, string>
> = Object.freeze({
  'no-uint8array-empty-every-some':
    'Eliminates vacuously constant `.every()`/`.some()` on `new Uint8Array(0)`',
  'no-uint8array-empty-slice':
    'Replaces `new Uint8Array(0).slice()` with `new Uint8Array(0)`',
  'no-uint8array-empty-join':
    "Replaces constant `new Uint8Array(0).join()` with `''`",
  'no-uint8array-empty-tostring':
    "Replaces constant `new Uint8Array(0).toString()` with `''`",
  'no-uint8array-empty-length':
    'Replaces constant `new Uint8Array(0).length` with `0`',
  'no-uint8array-empty-byteoffset':
    'Replaces constant `new Uint8Array(0).byteOffset` with `0`',
  'no-uint8array-empty-find':
    'Eliminates guaranteed-miss `.find*()` calls on `new Uint8Array(0)`',
  'no-uint8array-empty-filter-map':
    'Eliminates zero-iteration `.filter()`/`.map()` on `new Uint8Array(0)`',
  'no-string-empty-charcodeat':
    "Catches guaranteed `NaN` from `''.charCodeAt(n)`",
  'no-uint8array-empty-search':
    'Eliminates guaranteed-miss searches on `new Uint8Array(0)`',
  'no-uint8array-empty-reorder':
    'Replaces `new Uint8Array(0).toReversed()`/`.toSorted()` with `new Uint8Array(0)`',
  'no-uint8array-empty-fill':
    'Eliminates no-op `.fill()` calls on `new Uint8Array(0)`',
  'no-string-empty-localecompare-self':
    "Replaces constant `''.localeCompare('')` with `0`",
  'no-string-empty-iswellformed':
    "Replaces constant `''.isWellFormed()` with `true`",
  'no-string-empty-towellformed':
    "Replaces constant `''.toWellFormed()` with `''`",
  'no-new-map-from-empty-set': 'Replaces `new Map(new Set())` with `new Map()`',
  'no-array-from-empty-u8':
    'Replaces `Array.from(new Uint8Array(0))` with `[]`',
  'no-new-set-from-empty-map': 'Replaces `new Set(new Map())` with `new Set()`',
  'no-new-set-from-empty-u8':
    'Replaces `new Set(new Uint8Array(0))` with `new Set()`',
  'no-number-isinteger-number-infinity':
    'Replaces constant `Number.isInteger(Number.*_INFINITY)` with `false`',
})
