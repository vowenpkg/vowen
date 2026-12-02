/**
 * @file Pass 6 (Loops 101–120) authored-source Code-is-Law invariants:
 *   duplicate value-import hygiene, built-in prototype & XSS sink lockdown,
 *   type/constructor correctness traps, zero-allocation fs/Buffer/Date idioms,
 *   and legacy TLS/HTTP/Node API removal.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass6SourceInvariantRuleId =
  | 'no-duplicate-value-import'
  | 'no-new-non-constructor'
  | 'no-prototype-mutation'
  | 'no-innerhtml-or-document-write'
  | 'no-typeof-invalid-tag'
  | 'no-instanceof-primitive'
  | 'no-array-fill-mutable-literal'
  | 'no-replace-all-regex-missing-g'
  | 'no-fs-readfile-tostring-utf8'
  | 'no-buffer-from-byte-length'
  | 'no-new-date-now-redundant'
  | 'no-deprecated-fs-access-constants'
  | 'no-deprecated-os-tmpdir-camel'
  | 'no-deprecated-eventemitter-listenercount'
  | 'no-deprecated-crypto-fips-or-sign'
  | 'no-weak-tls-protocol-version'
  | 'no-insecure-http-fetch'
  | 'no-process-abort-call'
  | 'no-array-at-zero-or-substring-zero'
  | 'no-redundant-object-assign-single'

export interface Pass6SourceInvariantRule {
  readonly id: Pass6SourceInvariantRuleId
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

function defPass6Rule(
  id: Pass6SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
  allowStringStart = false,
): Pass6SourceInvariantRule {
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

export const PASS6_SOURCE_INVARIANT_RULES: readonly Pass6SourceInvariantRule[] =
  [
    defPass6Rule(
      'no-duplicate-value-import',
      'esm',
      /^[ \t]*import\s+(?!type\b)[^;\n]*?\bfrom\s+(['"][^'"]+['"])(?:[ \t]*;?\r?\n(?:[ \t]*(?:import|export)[^\n]*\r?\n){0,8})[ \t]*import\s+(?!type\b)[^;\n]*?\bfrom\s+\1/mu,
      'Merge duplicate value `import` statements from the same module specifier into a single import.',
      'code-with-strings',
    ),
    defPass6Rule(
      'no-new-non-constructor',
      'type-safety',
      /\bnew\s+(?:Math|JSON|Reflect|Atomics)\s*\(/u,
      '`Math`, `JSON`, `Reflect`, and `Atomics` are namespace objects and throw `TypeError` with `new`.',
    ),
    defPass6Rule(
      'no-prototype-mutation',
      'security',
      /\b(?:Array|Object|String|Number|Boolean|Function|RegExp|Date|Promise|Map|Set)\.prototype\.[A-Za-z_$][\w$]*\s*=(?!=)/u,
      'Do not mutate built-in prototypes (global pollution and severe V8 IC invalidation).',
    ),
    defPass6Rule(
      'no-innerhtml-or-document-write',
      'security',
      /\.(?:innerHTML|outerHTML)\s*=(?!=)|\bdocument\.write(?:ln)?\s*\(/u,
      'Avoid DOM XSS sinks (`innerHTML`, `outerHTML`, `document.write`); use `textContent` or safe DOM builders.',
    ),
    defPass6Rule(
      'no-typeof-invalid-tag',
      'type-safety',
      /\btypeof\s+[A-Za-z_$][\w$.[\]]*\s*[!=]==\s*['"](?!undefined|object|boolean|number|string|function|symbol|bigint)[a-zA-Z]+['"]/u,
      'Invalid `typeof` comparison tag (valid results are `undefined`, `object`, `boolean`, `number`, `string`, `function`, `symbol`, `bigint`).',
      'code-with-strings',
    ),
    defPass6Rule(
      'no-instanceof-primitive',
      'type-safety',
      /\binstanceof\s+(?:String|Number|Boolean|Symbol|BigInt)\b/u,
      'Primitive values fail `instanceof String/Number/Boolean/Symbol/BigInt`; check with `typeof`.',
    ),
    defPass6Rule(
      'no-array-fill-mutable-literal',
      'immutability',
      /\.fill\s*\(\s*(?:\{\s*\}|\[\s*\])\s*\)/u,
      '`.fill({})`/`.fill([])` aliases the same mutable object across every slot; use `Array.from({ length }, () => ({}))`.',
    ),
    defPass6Rule(
      'no-replace-all-regex-missing-g',
      'error-hygiene',
      /\.replaceAll\s*\(\s*\/[^/\n]+\/(?![a-z]*g)[a-z]*\s*,/u,
      '`.replaceAll()` with a regex missing the `/g` flag throws `TypeError` at runtime.',
      'source',
    ),
    defPass6Rule(
      'no-fs-readfile-tostring-utf8',
      'v8-perf',
      /\breadFileSync\s*\(\s*[^,)\n]+\s*\)\.toString\s*\(\s*(?:['"]utf-?8['"])?\s*\)/u,
      "Pass `'utf8'` directly to `readFileSync(path, 'utf8')` instead of allocating a `Buffer` and calling `.toString()`.",
      'code-with-strings',
      true,
    ),
    defPass6Rule(
      'no-buffer-from-byte-length',
      'v8-perf',
      /\bBuffer\.from\s*\([^,)\n]+\)\.(?:length|byteLength)\b/u,
      'Use `Buffer.byteLength(value)` instead of allocating `Buffer.from(value).length`.',
      'code',
      true,
    ),
    defPass6Rule(
      'no-new-date-now-redundant',
      'v8-perf',
      /\bnew\s+Date\s*\(\s*Date\.now\s*\(\s*\)\s*\)/u,
      'Use `new Date()` directly instead of redundant `new Date(Date.now())`.',
      'code',
      true,
    ),
    defPass6Rule(
      'no-deprecated-fs-access-constants',
      'modern-node',
      /\bfs\.(?:F_OK|R_OK|W_OK|X_OK)\b/u,
      'Use `fs.constants.F_OK`/`R_OK`/`W_OK`/`X_OK` instead of deprecated top-level `fs.F_OK` constants.',
    ),
    defPass6Rule(
      'no-deprecated-os-tmpdir-camel',
      'modern-node',
      /\bos\.tmpDir\s*\(/u,
      'Removed `os.tmpDir()` throws at runtime; use lowercase `os.tmpdir()`.',
    ),
    defPass6Rule(
      'no-deprecated-eventemitter-listenercount',
      'modern-node',
      /\bEventEmitter\.listenerCount\s*\(/u,
      'Deprecated `EventEmitter.listenerCount(emitter, event)`; call `emitter.listenerCount(event)`.',
    ),
    defPass6Rule(
      'no-deprecated-crypto-fips-or-sign',
      'security',
      /\bcrypto\.fips\b|\bsetFips\s*\(|\bcreateSign\s*\(\s*['"](?:RSA-|rsa-)?(?:MD5|md5|SHA1|sha1)['"]/u,
      'Avoid deprecated `crypto.fips` and weak MD5/SHA1 `createSign()` algorithms; use SHA-256+.',
      'code-with-strings',
    ),
    defPass6Rule(
      'no-weak-tls-protocol-version',
      'security',
      /['"](?:SSLv2|SSLv3|TLSv1(?:\.0|\.1|_0|_1)?)(?:_method)?['"]/u,
      'Avoid obsolete SSLv2/SSLv3/TLS 1.0/1.1 protocol strings; enforce TLSv1.2+.',
      'code-with-strings',
      false,
      true,
    ),
    defPass6Rule(
      'no-insecure-http-fetch',
      'security',
      /\bfetch\s*\(\s*['"]http:\/\/(?!localhost|127\.0\.0\.1|0\.0\.0\.0)/u,
      'Avoid cleartext `http://` remote `fetch()` requests; use `https://`.',
      'code-with-strings',
    ),
    defPass6Rule(
      'no-process-abort-call',
      'error-hygiene',
      /\bprocess\.abort\s*\(/u,
      'Avoid `process.abort()` (dumps core and skips cleanup handlers); throw an `Error` or set `process.exitCode`.',
    ),
    defPass6Rule(
      'no-array-at-zero-or-substring-zero',
      'modern-node',
      /\.at\s*\(\s*0\s*\)|\.substring\s*\(\s*0\s*\)/u,
      'Use direct `[0]` indexing instead of `.at(0)` and remove no-op `.substring(0)`.',
    ),
    defPass6Rule(
      'no-redundant-object-assign-single',
      'v8-perf',
      /\bObject\.assign\s*\(\s*[^,)\n]+\s*\)|\bPromise\.all\s*\(\s*\[\s*\]\s*\)/u,
      'Remove no-op single-argument `Object.assign(x)` and empty `Promise.all([])` calls.',
    ),
  ] as const

export const PASS6_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass6SourceInvariantRuleId, string>
> = Object.freeze({
  'no-duplicate-value-import':
    'Consolidates duplicate module imports into a single declaration',
  'no-new-non-constructor':
    'Prevents `TypeError` crashes from calling `new` on `Math`/`JSON`/`Reflect`/`Atomics`',
  'no-prototype-mutation':
    'Blocks built-in prototype monkey-patching and global IC invalidation',
  'no-innerhtml-or-document-write':
    'Eliminates DOM XSS sinks (`innerHTML`, `outerHTML`, `document.write`)',
  'no-typeof-invalid-tag':
    'Catches always-false `typeof` comparisons against invalid type names',
  'no-instanceof-primitive':
    'Prevents always-false `instanceof String`/`Number`/`Boolean` checks',
  'no-array-fill-mutable-literal':
    'Prevents shared-reference aliasing bugs from `.fill({})`/`.fill([])`',
  'no-replace-all-regex-missing-g':
    'Prevents runtime `TypeError` from `.replaceAll()` regexes without `/g`',
  'no-fs-readfile-tostring-utf8':
    "Avoids intermediate Buffer allocations via `readFileSync(path, 'utf8')`",
  'no-buffer-from-byte-length':
    'Measures UTF-8 byte lengths allocation-free via `Buffer.byteLength()`',
  'no-new-date-now-redundant':
    'Removes redundant `Date.now()` calls inside `new Date()`',
  'no-deprecated-fs-access-constants':
    'Uses `fs.constants.*` instead of deprecated top-level `fs.F_OK` constants',
  'no-deprecated-os-tmpdir-camel':
    'Prevents crashes from removed `os.tmpDir()` via `os.tmpdir()`',
  'no-deprecated-eventemitter-listenercount':
    'Uses `emitter.listenerCount()` over deprecated `EventEmitter.listenerCount()`',
  'no-deprecated-crypto-fips-or-sign':
    'Blocks deprecated `crypto.fips` and weak MD5/SHA1 signing digests',
  'no-weak-tls-protocol-version':
    'Blocks obsolete SSLv2/SSLv3/TLS 1.0/1.1 protocol configurations',
  'no-insecure-http-fetch':
    'Enforces encrypted `https://` transport on remote `fetch()` calls',
  'no-process-abort-call':
    'Prevents ungraceful core-dump crashes from `process.abort()`',
  'no-array-at-zero-or-substring-zero':
    'Uses direct `[0]` indexing and removes no-op `.substring(0)` calls',
  'no-redundant-object-assign-single':
    'Removes no-op single-arg `Object.assign(x)` and empty `Promise.all([])`',
})
