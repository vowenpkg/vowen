/**
 * @file Pass 3 (Loops 41–60) authored-source Code-is-Law invariants:
 *   cached-length indexed loops, increment/decrement hygiene, strict equality,
 *   V8 null-prototype literals, modern array/string/date/math idioms, and
 *   deprecated Node internal API lockdown.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type ExtraSourceInvariantRuleId =
  | 'no-uncached-for-length'
  | 'no-increment-decrement-operator'
  | 'no-loose-equality'
  | 'no-slow-null-prototype'
  | 'no-indexof-boolean'
  | 'no-new-regexp-static-literal'
  | 'no-math-pow'
  | 'no-array-concat-empty'
  | 'no-apply-spread'
  | 'no-void-zero'
  | 'no-legacy-global-identifier'
  | 'no-with-statement'
  | 'no-timer-string-eval'
  | 'no-console-debug-trace'
  | 'no-os-platform-arch-call'
  | 'no-deprecated-string-trim-aliases'
  | 'no-deprecated-date-methods'
  | 'no-deprecated-proto-accessors'
  | 'no-promise-reject-literal'
  | 'no-deprecated-node-internals'

export interface ExtraSourceInvariantRule {
  readonly id: ExtraSourceInvariantRuleId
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

function defExtraRule(
  id: ExtraSourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): ExtraSourceInvariantRule {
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
    autoFixable,
    fileFilter: undefined,
  }
}

export const EXTRA_SOURCE_INVARIANT_RULES: readonly ExtraSourceInvariantRule[] =
  [
    defExtraRule(
      'no-uncached-for-length',
      'v8-perf',
      /\bfor\s*\(\s*let\s+([A-Za-z_$][\w$]*)\s*=\s*[^;]+;\s*\1\s*<\s*[A-Za-z_$][\w$.[\]'"]*\.length\s*;/u,
      'Cache `.length` in the `for` loop head (`for (let i = 0, { length } = arr; i < length; i += 1)`).',
      'code',
      true,
    ),
    defExtraRule(
      'no-increment-decrement-operator',
      'modern-node',
      /(?:[A-Za-z0-9_$\])]\s*(?:\+\+|--)|(?:\+\+|--)\s*[A-Za-z_$])/u,
      'Use explicit `+= 1` / `-= 1` instead of `++` / `--` to avoid postfix-return off-by-one bugs.',
      'code',
      true,
    ),
    defExtraRule(
      'no-loose-equality',
      'type-safety',
      /(?:^|[^!=<>])==(?!=)|(?:^|[^!])!=(?!=)/u,
      'Use strict equality (`===` / `!==`) instead of coercive `==` / `!=`.',
    ),
    defExtraRule(
      'no-slow-null-prototype',
      'v8-perf',
      /\bObject\.create\s*\(\s*null\s*\)/u,
      'Prefer `{ __proto__: null }` over `Object.create(null)` for faster V8 null-prototype allocation.',
      'code',
      true,
    ),
    defExtraRule(
      'no-indexof-boolean',
      'modern-node',
      /\.indexOf\s*\([^)]+\)\s*(?:[!=]==\s*-1|<\s*0|>=\s*0)/u,
      'Use `.includes()` instead of `.indexOf(...) !== -1` / `=== -1` / `>= 0` / `< 0` for membership checks.',
    ),
    defExtraRule(
      'no-new-regexp-static-literal',
      'v8-perf',
      /\bnew\s+RegExp\s*\(\s*['"][^'"]*['"](?:\s*,\s*['"][^'"]*['"])?\s*\)/u,
      'Use a regex literal `/.../` instead of `new RegExp("...")` for static patterns.',
      'code-with-strings',
    ),
    defExtraRule(
      'no-math-pow',
      'modern-node',
      /\bMath\.pow\s*\(/u,
      'Use the `**` exponentiation operator instead of `Math.pow()`.',
    ),
    defExtraRule(
      'no-array-concat-empty',
      'v8-perf',
      /\[\s*\]\.concat\s*\(/u,
      'Use array spread (`[...arr]`) instead of `[].concat(...)`.',
    ),
    defExtraRule(
      'no-apply-spread',
      'v8-perf',
      /\.apply\s*\(\s*(?:null|undefined|Math)\s*,/u,
      'Use spread arguments (`fn(...args)`) instead of `.apply(null/undefined/Math, args)`.',
    ),
    defExtraRule(
      'no-void-zero',
      'modern-node',
      /\bvoid\s+0\b/u,
      'Use `undefined` instead of minifier-style `void 0`.',
      'code',
      true,
    ),
    defExtraRule(
      'no-legacy-global-identifier',
      'modern-node',
      /(?:^|[^\w.$])global\.[A-Za-z_$]/u,
      'Use standard `globalThis` instead of Node-legacy `global`.',
      'code',
      true,
    ),
    defExtraRule(
      'no-with-statement',
      'v8-perf',
      /\bwith\s*\(/u,
      'Avoid `with (...)` statements (SyntaxError in strict mode and severe V8 scope deopt).',
    ),
    defExtraRule(
      'no-timer-string-eval',
      'security',
      /\bset(?:Timeout|Interval)\s*\(\s*['"`]/u,
      'Avoid passing string code to `setTimeout`/`setInterval` (implicit `eval`); pass a function.',
      'code-with-strings',
    ),
    defExtraRule(
      'no-console-debug-trace',
      'tooling',
      /\bconsole\.(?:debug|trace|dir|table|time|timeEnd)\s*\(/u,
      'Remove stray `console.debug`/`trace`/`dir`/`table`/`time` diagnostics from authored source.',
    ),
    defExtraRule(
      'no-os-platform-arch-call',
      'v8-perf',
      /\bos\.(?:platform|arch)\s*\(\s*\)/u,
      'Read cached `process.platform` / `process.arch` instead of calling `os.platform()` / `os.arch()`.',
      'code',
      true,
    ),
    defExtraRule(
      'no-deprecated-string-trim-aliases',
      'modern-node',
      /\.trim(?:Left|Right)\s*\(\s*\)/u,
      'Use `.trimStart()` / `.trimEnd()` instead of deprecated Annex B `.trimLeft()` / `.trimRight()`.',
      'code',
      true,
    ),
    defExtraRule(
      'no-deprecated-date-methods',
      'modern-node',
      /\.(?:getYear|setYear|toGMTString)\s*\(/u,
      'Use `.getFullYear()` / `.setFullYear()` / `.toUTCString()` instead of deprecated Y2K-era Date methods.',
    ),
    defExtraRule(
      'no-deprecated-proto-accessors',
      'security',
      /\.(?:__defineGetter__|__defineSetter__|__lookupGetter__|__lookupSetter__)\s*\(|\barguments\.(?:callee|caller)\b/u,
      'Avoid deprecated Annex B prototype accessors and `arguments.callee`/`caller`.',
    ),
    defExtraRule(
      'no-promise-reject-literal',
      'error-hygiene',
      /\b(?:Promise\.)?reject\s*\(\s*(?:['"`]|\d+|true|false|null|undefined)\b/u,
      'Reject promises with an `Error` instance instead of a primitive literal to preserve stack traces.',
      'code-with-strings',
    ),
    defExtraRule(
      'no-deprecated-node-internals',
      'security',
      /\bprocess\.(?:_linkedBinding|binding)\s*\(|\brequire\.cache\b|\bpseudoRandomBytes\s*\(|\butil\.is(?:Array|Object|String|Number|Function|Null|RegExp|Date|Error)\s*\(/u,
      'Avoid undocumented/removed Node internals (`process.binding`, `require.cache`, `pseudoRandomBytes`, `util.is*`).',
    ),
  ] as const

export const EXTRA_SOURCE_INVARIANT_WINS: Readonly<
  Record<ExtraSourceInvariantRuleId, string>
> = Object.freeze({
  'no-uncached-for-length':
    'Caches loop bounds in `{ length } = arr` for predictable V8 tight loops',
  'no-increment-decrement-operator':
    'Eliminates postfix-return off-by-one hazards with explicit `+= 1` / `-= 1`',
  'no-loose-equality':
    'Eliminates implicit JS type coercion bugs via `===` / `!==`',
  'no-slow-null-prototype':
    'Uses fast V8 `{ __proto__: null }` literals instead of `Object.create(null)`',
  'no-indexof-boolean':
    'Clarifies membership checks with `.includes()` instead of `-1` index sentinels',
  'no-new-regexp-static-literal':
    'Compiles static regex patterns ahead of time as `/.../` literals',
  'no-math-pow': 'Uses native `**` exponentiation instead of `Math.pow()`',
  'no-array-concat-empty':
    'Replaces `[].concat(...)` with concise `[...arr]` array spread',
  'no-apply-spread':
    'Eliminates `.apply(null/Math, args)` frame overhead via spread calls',
  'no-void-zero': 'Uses readable `undefined` instead of minifier `void 0`',
  'no-legacy-global-identifier':
    'Uses cross-runtime standard `globalThis` instead of Node-legacy `global`',
  'no-with-statement':
    'Blocks scope-deoptimizing `with (...)` statements forbidden in strict mode',
  'no-timer-string-eval':
    'Blocks implicit `eval` via string callbacks in `setTimeout`/`setInterval`',
  'no-console-debug-trace':
    'Keeps stray `console.debug`/`trace`/`dir`/`time` calls out of production source',
  'no-os-platform-arch-call':
    'Reads cached `process.platform`/`process.arch` instead of C++ `os` calls',
  'no-deprecated-string-trim-aliases':
    'Replaces Annex B `.trimLeft()`/`.trimRight()` with `.trimStart()`/`.trimEnd()`',
  'no-deprecated-date-methods':
    'Blocks Y2K-era `.getYear()`/`.setYear()`/`.toGMTString()` Date methods',
  'no-deprecated-proto-accessors':
    'Blocks deprecated `__defineGetter__`/`__lookupGetter__` and `arguments.callee`',
  'no-promise-reject-literal':
    'Preserves async Error stack traces by rejecting with `Error` instances',
  'no-deprecated-node-internals':
    'Blocks private/removed `process.binding`, `require.cache`, and `util.is*` APIs',
})
