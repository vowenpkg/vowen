/**
 * @file Pass 61 (Loops 1,201–1,220) authored-source Code-is-Law invariants:
 *   `WeakSet`/`WeakMap`/`Object`/`Array.from*`/`Iterator.from` nullish &
 *   primitive `TypeError` guards and discarded `URLPattern`/
 *   `CompressionStream`/`BroadcastChannel` allocation statements.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass61SourceInvariantRuleId =
  | 'no-new-weakset-primitive-elem'
  | 'no-new-weakmap-primitive-key'
  | 'no-object-getownpropdesc-null-undef'
  | 'no-object-getownpropnames-null-undef'
  | 'no-object-getownpropsymbols-null-undef'
  | 'no-object-getownpropdescs-null-undef'
  | 'no-object-getprototypeof-null-undef'
  | 'no-object-hasown-null-undef'
  | 'no-object-keys-null-undef'
  | 'no-object-fromentries-primitive'
  | 'no-object-assign-null-undef-target'
  | 'no-object-create-primitive-proto'
  | 'no-object-groupby-null-undef'
  | 'no-map-groupby-null-undef'
  | 'no-array-from-null-undef'
  | 'no-array-from-async-null-undef'
  | 'no-iterator-from-null-undef'
  | 'no-unused-new-url-pattern-stmt'
  | 'no-unused-new-compression-stream-stmt'
  | 'no-unused-new-broadcast-channel-stmt'

export interface Pass61SourceInvariantRule {
  readonly id: Pass61SourceInvariantRuleId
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

function defPass61Rule(
  id: Pass61SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
): Pass61SourceInvariantRule {
  // Identical property order and defaults as defRule() to preserve monomorphic V8 hidden classes.
  return {
    id,
    category,
    pattern,
    message,
    target,
    matchComments: false,
    allowCommentInside: false,
    allowStringStart: false,
    autoFixable: false,
    fileFilter: undefined,
  }
}

export const PASS61_SOURCE_INVARIANT_RULES: readonly Pass61SourceInvariantRule[] =
  [
    defPass61Rule(
      'no-new-weakset-primitive-elem',
      'error-hygiene',
      /\bnew\s+WeakSet\s*\(\s*\[\s*(?:null|undefined|true|false|\d+|['"][^'"\n]*['"])\s*[,\]]/u,
      '`new WeakSet()` values must be objects or unregistered symbols (throws `TypeError`).',
      'code-with-strings',
    ),
    defPass61Rule(
      'no-new-weakmap-primitive-key',
      'error-hygiene',
      /\bnew\s+WeakMap\s*\(\s*\[\s*\[\s*(?:null|undefined|true|false|\d+|['"][^'"\n]*['"])\s*,/u,
      '`new WeakMap()` keys must be objects or unregistered symbols (throws `TypeError`).',
      'code-with-strings',
    ),
    defPass61Rule(
      'no-object-getownpropdesc-null-undef',
      'error-hygiene',
      /\bObject\.getOwnPropertyDescriptor\s*\(\s*(?:null|undefined)\s*,/u,
      '`Object.getOwnPropertyDescriptor(null|undefined, k)` always throws `TypeError`.',
    ),
    defPass61Rule(
      'no-object-getownpropnames-null-undef',
      'error-hygiene',
      /\bObject\.getOwnPropertyNames\s*\(\s*(?:null|undefined)\s*\)/u,
      '`Object.getOwnPropertyNames(null|undefined)` always throws `TypeError`.',
    ),
    defPass61Rule(
      'no-object-getownpropsymbols-null-undef',
      'error-hygiene',
      /\bObject\.getOwnPropertySymbols\s*\(\s*(?:null|undefined)\s*\)/u,
      '`Object.getOwnPropertySymbols(null|undefined)` always throws `TypeError`.',
    ),
    defPass61Rule(
      'no-object-getownpropdescs-null-undef',
      'error-hygiene',
      /\bObject\.getOwnPropertyDescriptors\s*\(\s*(?:null|undefined)\s*\)/u,
      '`Object.getOwnPropertyDescriptors(null|undefined)` always throws `TypeError`.',
    ),
    defPass61Rule(
      'no-object-getprototypeof-null-undef',
      'error-hygiene',
      /\bObject\.getPrototypeOf\s*\(\s*(?:null|undefined)\s*\)/u,
      '`Object.getPrototypeOf(null|undefined)` always throws `TypeError`.',
    ),
    defPass61Rule(
      'no-object-hasown-null-undef',
      'error-hygiene',
      /\bObject\.hasOwn\s*\(\s*(?:null|undefined)\s*,/u,
      '`Object.hasOwn(null|undefined, k)` always throws `TypeError`.',
    ),
    defPass61Rule(
      'no-object-keys-null-undef',
      'error-hygiene',
      /\bObject\.(?:keys|values|entries)\s*\(\s*(?:null|undefined)\s*\)/u,
      '`Object.keys/values/entries(null|undefined)` always throws `TypeError`.',
    ),
    defPass61Rule(
      'no-object-fromentries-primitive',
      'error-hygiene',
      /\bObject\.fromEntries\s*\(\s*(?:null|undefined|true|false|\d+)\s*\)/u,
      '`Object.fromEntries()` requires an iterable of pairs (throws `TypeError` on primitives).',
    ),
    defPass61Rule(
      'no-object-assign-null-undef-target',
      'error-hygiene',
      /\bObject\.assign\s*\(\s*(?:null|undefined)\s*[,)]/u,
      '`Object.assign(null|undefined, ...)` always throws `TypeError`.',
    ),
    defPass61Rule(
      'no-object-create-primitive-proto',
      'error-hygiene',
      /\bObject\.create\s*\(\s*(?:undefined|true|false|\d+|['"][^'"\n]*['"])\s*[,)]/u,
      '`Object.create()` prototype must be an object or `null` (throws `TypeError`).',
      'code-with-strings',
    ),
    defPass61Rule(
      'no-object-groupby-null-undef',
      'error-hygiene',
      /\bObject\.groupBy\s*\(\s*(?:null|undefined)\s*,/u,
      '`Object.groupBy(null|undefined, fn)` always throws `TypeError`.',
    ),
    defPass61Rule(
      'no-map-groupby-null-undef',
      'error-hygiene',
      /\bMap\.groupBy\s*\(\s*(?:null|undefined)\s*,/u,
      '`Map.groupBy(null|undefined, fn)` always throws `TypeError`.',
    ),
    defPass61Rule(
      'no-array-from-null-undef',
      'error-hygiene',
      /\bArray\.from\s*\(\s*(?:null|undefined)\s*[,)]/u,
      '`Array.from(null|undefined)` always throws `TypeError`.',
    ),
    defPass61Rule(
      'no-array-from-async-null-undef',
      'error-hygiene',
      /\bArray\.fromAsync\s*\(\s*(?:null|undefined)\s*[,)]/u,
      '`Array.fromAsync(null|undefined)` always rejects with `TypeError`.',
    ),
    defPass61Rule(
      'no-iterator-from-null-undef',
      'error-hygiene',
      /\bIterator\.from\s*\(\s*(?:null|undefined)\s*\)/u,
      '`Iterator.from(null|undefined)` always throws `TypeError`.',
    ),
    defPass61Rule(
      'no-unused-new-url-pattern-stmt',
      'v8-perf',
      /^[ \t]*new\s+URLPattern\s*\([^)\n]*\)\s*;?[ \t]*$/mu,
      'Remove discarded `new URLPattern()` allocation statement.',
    ),
    defPass61Rule(
      'no-unused-new-compression-stream-stmt',
      'v8-perf',
      /^[ \t]*new\s+(?:Compression|Decompression)Stream\s*\([^)\n]+\)\s*;?[ \t]*$/mu,
      'Remove discarded `new CompressionStream()` / `DecompressionStream()` statement.',
    ),
    defPass61Rule(
      'no-unused-new-broadcast-channel-stmt',
      'v8-perf',
      /^[ \t]*new\s+BroadcastChannel\s*\([^)\n]+\)\s*;?[ \t]*$/mu,
      'Remove discarded `new BroadcastChannel()` allocation statement.',
    ),
  ] as const

export const PASS61_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass61SourceInvariantRuleId, string>
> = Object.freeze({
  'no-new-weakset-primitive-elem':
    'Prevents `TypeError` from primitive elements in `new WeakSet()`',
  'no-new-weakmap-primitive-key':
    'Prevents `TypeError` from primitive keys in `new WeakMap()`',
  'no-object-getownpropdesc-null-undef':
    'Prevents `TypeError` from nullish targets in `Object.getOwnPropertyDescriptor()`',
  'no-object-getownpropnames-null-undef':
    'Prevents `TypeError` from nullish targets in `Object.getOwnPropertyNames()`',
  'no-object-getownpropsymbols-null-undef':
    'Prevents `TypeError` from nullish targets in `Object.getOwnPropertySymbols()`',
  'no-object-getownpropdescs-null-undef':
    'Prevents `TypeError` from nullish targets in `Object.getOwnPropertyDescriptors()`',
  'no-object-getprototypeof-null-undef':
    'Prevents `TypeError` from nullish targets in `Object.getPrototypeOf()`',
  'no-object-hasown-null-undef':
    'Prevents `TypeError` from nullish targets in `Object.hasOwn()`',
  'no-object-keys-null-undef':
    'Prevents `TypeError` from nullish targets in `Object.keys/values/entries()`',
  'no-object-fromentries-primitive':
    'Prevents `TypeError` from non-iterable primitives in `Object.fromEntries()`',
  'no-object-assign-null-undef-target':
    'Prevents `TypeError` from nullish targets in `Object.assign()`',
  'no-object-create-primitive-proto':
    'Prevents `TypeError` from invalid primitive prototypes in `Object.create()`',
  'no-object-groupby-null-undef':
    'Prevents `TypeError` from nullish iterables in `Object.groupBy()`',
  'no-map-groupby-null-undef':
    'Prevents `TypeError` from nullish iterables in `Map.groupBy()`',
  'no-array-from-null-undef':
    'Prevents `TypeError` from nullish sources in `Array.from()`',
  'no-array-from-async-null-undef':
    'Prevents `TypeError` rejections from nullish sources in `Array.fromAsync()`',
  'no-iterator-from-null-undef':
    'Prevents `TypeError` from nullish inputs in `Iterator.from()`',
  'no-unused-new-url-pattern-stmt':
    'Removes discarded `new URLPattern()` allocation statements',
  'no-unused-new-compression-stream-stmt':
    'Removes discarded `new CompressionStream()` / `DecompressionStream()` statements',
  'no-unused-new-broadcast-channel-stmt':
    'Removes discarded `new BroadcastChannel()` allocation statements',
})
