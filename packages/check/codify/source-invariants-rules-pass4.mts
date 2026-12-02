/**
 * @file Pass 4 (Loops 61–80) authored-source Code-is-Law invariants:
 *   supply-chain runner hygiene, prototype-pollution & V8 prototype-chain
 *   guards, operator-precedence & NaN/-0 correctness traps, allocation-free
 *   array idioms, and deprecated Node/Annex B API lockdown.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass4SourceInvariantRuleId =
  | 'no-npx-dlx-in-source'
  | 'no-object-assign-json-parse'
  | 'no-set-prototype-of'
  | 'no-compare-nan'
  | 'no-compare-neg-zero'
  | 'no-new-symbol-bigint'
  | 'no-negated-instanceof-in'
  | 'no-empty-destructuring'
  | 'no-empty-else-finally'
  | 'no-filter-length-existence'
  | 'no-map-flat-one'
  | 'no-redundant-slice-zero'
  | 'no-deprecated-string-html'
  | 'no-weak-hmac-digest'
  | 'no-deprecated-querystring'
  | 'no-deprecated-util-legacy'
  | 'no-process-umask-no-arg'
  | 'no-string-octal-fs-mode'
  | 'no-console-assert'
  | 'no-indirect-eval'

export interface Pass4SourceInvariantRule {
  readonly id: Pass4SourceInvariantRuleId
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

const isNotCodeIsLawRuleFile = (rel: string): boolean =>
  !rel.startsWith('packages/check/codify/')

function defPass4Rule(
  id: Pass4SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
  fileFilter?: (relPath: string) => boolean,
): Pass4SourceInvariantRule {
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
    fileFilter,
  }
}

export const PASS4_SOURCE_INVARIANT_RULES: readonly Pass4SourceInvariantRule[] =
  [
    defPass4Rule(
      'no-npx-dlx-in-source',
      'security',
      /(?:\[\s*['"](?:npx|bunx)['"]|\b(?:npx\s+-y|pnpm\s+dlx|yarn\s+dlx)\b)/u,
      'Avoid unpinned `npx`/`bunx`/`pnpm dlx`/`yarn dlx` execution in source; invoke pinned local binaries directly.',
      'code-with-strings',
      false,
      isNotCodeIsLawRuleFile,
    ),
    defPass4Rule(
      'no-object-assign-json-parse',
      'security',
      /\bObject\.assign\s*\([^,\n]+,\s*JSON\.parse\s*\(/u,
      'Avoid `Object.assign(target, JSON.parse(...))` (prototype-pollution risk on `"__proto__"`); copy own safe keys explicitly.',
    ),
    defPass4Rule(
      'no-set-prototype-of',
      'v8-perf',
      /\b(?:Object|Reflect)\.setPrototypeOf\s*\(/u,
      'Avoid `Object.setPrototypeOf()`/`Reflect.setPrototypeOf()` (severe V8 prototype-chain deopt); construct with the final prototype.',
    ),
    defPass4Rule(
      'no-compare-nan',
      'type-safety',
      /[!=]==\s*NaN\b|\bNaN\s*[!=]==/u,
      'Direct comparison with `NaN` is always false/true; use `Number.isNaN()`.',
      'code',
      true,
    ),
    defPass4Rule(
      'no-compare-neg-zero',
      'type-safety',
      /[!=]==\s*-0(?![.\d])/u,
      'In JavaScript `0 === -0` is true; use `Object.is(x, -0)` to distinguish negative zero.',
    ),
    defPass4Rule(
      'no-new-symbol-bigint',
      'type-safety',
      /\bnew\s+(?:Symbol|BigInt)\s*\(/u,
      '`Symbol` and `BigInt` are not constructors and throw `TypeError` with `new`; call them directly.',
    ),
    defPass4Rule(
      'no-negated-instanceof-in',
      'type-safety',
      /(?:^|[^\w$])![A-Za-z_$][\w$.]*\s+(?:instanceof|in)\b/u,
      'Negated left-hand side of `instanceof`/`in` binds tightly (`(!x) instanceof T`); wrap as `!(x instanceof T)` or `!(k in obj)`.',
    ),
    defPass4Rule(
      'no-empty-destructuring',
      'error-hygiene',
      /\b(?:const|let)\s+(?:\{\s*\}|\[\s*\])\s*=/u,
      'Avoid empty destructuring patterns (`const {} = ...` / `const [] = ...`).',
    ),
    defPass4Rule(
      'no-empty-else-finally',
      'error-hygiene',
      /\b(?:else|finally)\s*\{\s*\}/u,
      'Remove empty `else {}` / `finally {}` blocks.',
    ),
    defPass4Rule(
      'no-filter-length-existence',
      'v8-perf',
      /\.filter\s*\((?:[^()\n]|\([^()\n]*\))+\)\.length\s*(?:[!=]==\s*0|>\s*0)/u,
      'Avoid allocating an intermediate array with `.filter(...).length > 0`/`=== 0`; use `.some(...)`.',
    ),
    defPass4Rule(
      'no-map-flat-one',
      'v8-perf',
      /\.map\s*\((?:[^()\n]|\([^()\n]*\))+\)\.flat\s*\(\s*1?\s*\)/u,
      'Use single-pass `.flatMap(...)` instead of `.map(...).flat()`.',
    ),
    defPass4Rule(
      'no-redundant-slice-zero',
      'modern-node',
      /\.slice\s*\(\s*0\s*\)/u,
      'Avoid redundant `.slice(0)`; use `[...arr]` for shallow array copies or remove no-op string `.slice(0)`.',
    ),
    defPass4Rule(
      'no-deprecated-string-html',
      'modern-node',
      /\.(?:anchor|big|blink|bold|fixed|fontcolor|fontsize|italics|link|small|strike|sub|sup)\s*\(/u,
      'Avoid deprecated Annex B HTML string wrapper methods (`.bold()`, `.link()`, etc.).',
    ),
    defPass4Rule(
      'no-weak-hmac-digest',
      'security',
      /\bcreateHmac\s*\(\s*['"](?:md5|sha1)['"]\s*,/u,
      'Avoid weak `md5`/`sha1` HMAC digests; use `sha256` or `sha512`.',
      'code-with-strings',
    ),
    defPass4Rule(
      'no-deprecated-querystring',
      'modern-node',
      /\bfrom\s+['"](?:node:)?querystring['"]/u,
      'Avoid legacy `node:querystring` module; use WHATWG `URLSearchParams`.',
      'code-with-strings',
    ),
    defPass4Rule(
      'no-deprecated-util-legacy',
      'modern-node',
      /\butil\.(?:_extend|log|print|puts|debug|error)\s*\(/u,
      'Avoid removed/deprecated Node `util._extend`/`util.log`/`util.print` helpers.',
    ),
    defPass4Rule(
      'no-process-umask-no-arg',
      'modern-node',
      /\bprocess\.umask\s*\(\s*\)/u,
      'Zero-argument `process.umask()` is deprecated and fails in Worker threads.',
    ),
    defPass4Rule(
      'no-string-octal-fs-mode',
      'modern-node',
      /\bmode\s*:\s*['"]0?[0-7]{3,4}['"]/u,
      'Use numeric octal literals (`mode: 0o600`, `mode: 0o755`) instead of quoted mode strings.',
      'code-with-strings',
      true,
    ),
    defPass4Rule(
      'no-console-assert',
      'error-hygiene',
      /\bconsole\.assert\s*\(/u,
      '`console.assert()` logs without throwing; use `node:assert/strict` or throw an `Error`.',
    ),
    defPass4Rule(
      'no-indirect-eval',
      'security',
      /\(\s*0\s*,\s*eval\s*\)|\b(?:globalThis|window)\.eval\s*\(/u,
      'Indirect `eval` (`(0, eval)()` / `globalThis.eval()`) is forbidden in committed source.',
    ),
  ] as const

export const PASS4_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass4SourceInvariantRuleId, string>
> = Object.freeze({
  'no-npx-dlx-in-source':
    'Blocks unpinned runtime package downloads via `npx`/`dlx` in source',
  'no-object-assign-json-parse':
    'Prevents `__proto__` prototype pollution when merging parsed JSON objects',
  'no-set-prototype-of':
    'Avoids hidden-class deoptimizations from runtime prototype mutation',
  'no-compare-nan': 'Prevents always-false `=== NaN` bugs via `Number.isNaN()`',
  'no-compare-neg-zero':
    'Prevents `0 === -0` equality traps via `Object.is(x, -0)`',
  'no-new-symbol-bigint':
    'Prevents runtime `TypeError` from calling `new Symbol()` / `new BigInt()`',
  'no-negated-instanceof-in':
    'Prevents `!x instanceof T` / `!k in obj` operator-precedence bugs',
  'no-empty-destructuring':
    'Catches accidental no-op `const {} = ...` / `const [] = ...` bindings',
  'no-empty-else-finally': 'Removes dead empty `else {}` / `finally {}` blocks',
  'no-filter-length-existence':
    'Eliminates intermediate array allocations via `.some()` existence checks',
  'no-map-flat-one':
    'Eliminates double array allocation via single-pass `.flatMap()`',
  'no-redundant-slice-zero':
    'Removes redundant `.slice(0)` calls in favor of `[...arr]`',
  'no-deprecated-string-html':
    'Blocks deprecated Annex B HTML string wrapper methods',
  'no-weak-hmac-digest':
    'Enforces SHA-256+ digests on HMAC authentication tags',
  'no-deprecated-querystring':
    'Migrates legacy `node:querystring` imports to WHATWG `URLSearchParams`',
  'no-deprecated-util-legacy':
    'Blocks removed Node `util._extend`/`util.log`/`util.print` helpers',
  'no-process-umask-no-arg':
    'Prevents Worker-thread crashes from deprecated zero-arg `process.umask()`',
  'no-string-octal-fs-mode':
    'Enforces explicit numeric octal file permissions (`0o600`, `0o755`)',
  'no-console-assert':
    'Prevents silent assertion failures from non-throwing `console.assert()`',
  'no-indirect-eval':
    'Blocks indirect `eval` bypasses (`(0, eval)()`, `globalThis.eval()`)',
})
