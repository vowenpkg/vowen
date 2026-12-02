/**
 * @file Declarative 1,220-rule table for authored-source Code-is-Law invariants:
 *   type safety, immutability, error hygiene, V8 deopt avoidance, ESM
 *   correctness, security, iteration hygiene, allocation-free string replace,
 *   cryptographic/buffer safety, and modern Node 26 idioms.
 */

import { EXTENDED_SOURCE_INVARIANT_RULES } from './source-invariants-rules-extended.mts'
import type { ExtendedSourceInvariantRuleId } from './source-invariants-rules-extended.mts'
import { EXTRA_SOURCE_INVARIANT_RULES } from './source-invariants-rules-extra.mts'
import type { ExtraSourceInvariantRuleId } from './source-invariants-rules-extra.mts'
import { PASS4_SOURCE_INVARIANT_RULES } from './source-invariants-rules-pass4.mts'
import type { Pass4SourceInvariantRuleId } from './source-invariants-rules-pass4.mts'
import { PASS5_SOURCE_INVARIANT_RULES } from './source-invariants-rules-pass5.mts'
import type { Pass5SourceInvariantRuleId } from './source-invariants-rules-pass5.mts'
import { PASS6_SOURCE_INVARIANT_RULES } from './source-invariants-rules-pass6.mts'
import type { Pass6SourceInvariantRuleId } from './source-invariants-rules-pass6.mts'
import { PASS7_SOURCE_INVARIANT_RULES } from './source-invariants-rules-pass7.mts'
import type { Pass7SourceInvariantRuleId } from './source-invariants-rules-pass7.mts'
import { PASS8_SOURCE_INVARIANT_RULES } from './source-invariants-rules-pass8.mts'
import type { Pass8SourceInvariantRuleId } from './source-invariants-rules-pass8.mts'
import { PASS9_SOURCE_INVARIANT_RULES } from './source-invariants-rules-pass9.mts'
import type { Pass9SourceInvariantRuleId } from './source-invariants-rules-pass9.mts'
import { PASS10_SOURCE_INVARIANT_RULES } from './source-invariants-rules-pass10.mts'
import type { Pass10SourceInvariantRuleId } from './source-invariants-rules-pass10.mts'
import { PASS11_SOURCE_INVARIANT_RULES } from './source-invariants-rules-pass11.mts'
import type { Pass11SourceInvariantRuleId } from './source-invariants-rules-pass11.mts'

export type SourceInvariantCategory =
  | 'type-safety'
  | 'immutability'
  | 'error-hygiene'
  | 'v8-perf'
  | 'esm'
  | 'security'
  | 'modern-node'
  | 'tooling'

export type SourceInvariantTarget =
  | 'code'
  | 'code-with-strings'
  | 'source'
  | 'comments'

export type BaseSourceInvariantRuleId =
  | 'no-explicit-any'
  | 'no-inplace-sort'
  | 'no-silent-empty-catch'
  | 'no-delete-deopt'
  | 'no-throw-literal'
  | 'no-var-declaration'
  | 'no-eslint-disable'
  | 'no-extensionless-relative-import'
  | 'no-cjs-globals-in-mts'
  | 'no-deprecated-new-buffer'
  | 'no-deprecated-substr'
  | 'no-global-isnan-isfinite'
  | 'no-process-exit-in-lib'
  | 'no-process-chdir'
  | 'no-promise-race'
  | 'no-spawn-shell-true'
  | 'no-hardcoded-tmp-path'
  | 'no-env-mutation-in-source'
  | 'no-legacy-object-patterns'
  | 'no-todo-fixme-markers'
  | 'no-for-in-loop'
  | 'no-double-type-cast'
  | 'no-split-join-replace'
  | 'no-math-random-temp-path'
  | 'no-foreach-loop'
  | 'no-legacy-escape-unescape'
  | 'no-buffer-alloc-unsafe'
  | 'no-inplace-reverse'
  | 'no-inplace-splice'
  | 'no-global-parseint-parsefloat'
  | 'no-weak-crypto-hash'
  | 'no-async-promise-executor'
  | 'no-boxed-primitive-constructors'
  | 'no-proto-property-access'
  | 'no-deprecated-url-parse'
  | 'no-deprecated-fs-rmdir-recursive'
  | 'no-deprecated-node-builtins'
  | 'no-instanceof-array'
  | 'no-new-date-gettime'
  | 'no-redundant-boolean-ternary'

export type SourceInvariantRuleId =
  | BaseSourceInvariantRuleId
  | ExtraSourceInvariantRuleId
  | Pass4SourceInvariantRuleId
  | Pass5SourceInvariantRuleId
  | Pass6SourceInvariantRuleId
  | Pass7SourceInvariantRuleId
  | Pass8SourceInvariantRuleId
  | Pass9SourceInvariantRuleId
  | Pass10SourceInvariantRuleId
  | Pass11SourceInvariantRuleId
  | ExtendedSourceInvariantRuleId

export interface SourceInvariantRule {
  readonly id: SourceInvariantRuleId
  readonly category: SourceInvariantCategory
  readonly pattern: RegExp
  readonly message: string
  readonly target?: SourceInvariantTarget
  readonly matchComments?: boolean
  readonly allowCommentInside?: boolean
  readonly allowStringStart?: boolean
  readonly autoFixable?: boolean
  readonly fileFilter?: (relPath: string) => boolean
}

const isMtsFile = (rel: string): boolean => rel.endsWith('.mts')
const isLibOrCheckFile = (rel: string): boolean =>
  rel.startsWith('src/') ||
  rel.startsWith('packages/check/') ||
  rel.startsWith('scripts/quality/')
const isSourceOrCheckFile = (rel: string): boolean =>
  rel.startsWith('src/') || rel.startsWith('packages/check/')

const FLAG_MATCH_COMMENTS = 1
const FLAG_ALLOW_COMMENT_INSIDE = 2
const FLAG_ALLOW_STRING_START = 4

function defRule(
  id: SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
  fileFilter?: (relPath: string) => boolean,
  flags = 0,
): SourceInvariantRule {
  // Positional parameters avoid polymorphic opts objects and keep all 40 rule objects monomorphic.
  return {
    id,
    category,
    pattern,
    message,
    target,
    matchComments: (flags & FLAG_MATCH_COMMENTS) !== 0,
    allowCommentInside: (flags & FLAG_ALLOW_COMMENT_INSIDE) !== 0,
    allowStringStart: (flags & FLAG_ALLOW_STRING_START) !== 0,
    autoFixable,
    fileFilter,
  }
}

// Explicit 40-rule monomorphic table: each rule declares its exact regex, scope, and fix guidance.
export const SOURCE_INVARIANT_RULES: readonly SourceInvariantRule[] = [
  defRule(
    'no-explicit-any',
    'type-safety',
    /(?::\s*any\b|\bas\s+any\b|[<,]\s*any\s*[>,])/u,
    'Avoid explicit `any`; use `unknown` or a narrow structural type.',
  ),
  defRule(
    'no-inplace-sort',
    'immutability',
    /\.sort\s*\(/u,
    'Avoid in-place `.sort()` mutation; use `.toSorted()`.',
    'code',
    true,
  ),
  defRule(
    'no-silent-empty-catch',
    'error-hygiene',
    /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/u,
    'Avoid silent empty `catch {}`; handle the error or add a brief comment explaining why it is ignored.',
    'code',
    false,
    undefined,
    FLAG_ALLOW_COMMENT_INSIDE,
  ),
  defRule(
    'no-delete-deopt',
    'v8-perf',
    /^[ \t]*delete\s+[A-Za-z_$][\w$.[\]'"]*\s*;?[ \t]*$/mu,
    'Avoid `delete` on plain objects (V8 hidden-class deopt); use object rest destructuring or a `Map`.',
  ),
  defRule(
    'no-throw-literal',
    'error-hygiene',
    /\bthrow\s+(?:['"`]|(?:\d+|true|false|null|undefined)\b)/u,
    'Throw an `Error` instance instead of a primitive literal to preserve stack traces.',
  ),
  defRule(
    'no-var-declaration',
    'modern-node',
    /^[ \t]*(?:export\s+)?var\s+[A-Za-z_$]/mu,
    'Use `const` or `let` instead of `var`.',
  ),
  defRule(
    'no-eslint-disable',
    'tooling',
    /(?:\/\/|\/\*)\s*eslint-disable\b/u,
    'Repository uses oxlint, not ESLint; use `oxlint-disable-next-line` with a brief reason.',
    'comments',
    false,
    undefined,
    FLAG_MATCH_COMMENTS,
  ),
  defRule(
    'no-extensionless-relative-import',
    'esm',
    /^[ \t]*(?:import|export)\s+(?:(?:type|defer|source)\s+)?(?:(?:\*(?:\s+as\s+[$_\p{ID_Start}][$\u200C\u200D\p{ID_Continue}]*)?|[$_\p{ID_Start}][$\u200C\u200D\p{ID_Continue}]*(?:\s*,\s*(?:\*\s+as\s+[$_\p{ID_Start}][$\u200C\u200D\p{ID_Continue}]*|\{[^{};'"()=]*\}))?|\{[^{};'"()=]*\})\s+from\s+)?['"]\.\.?\/[^'"?$]+(?<!\.[cm]?[jt]s)(?<!\.json)(?<!\.wasm)['"]/mu,
    'ESM `.mts` relative imports must include an explicit file extension (e.g. `.mts`, `.json`).',
    'code-with-strings',
    false,
    isMtsFile,
  ),
  defRule(
    'no-cjs-globals-in-mts',
    'esm',
    /(?<![.\w$])__(?:dirname|filename)\b/u,
    'CommonJS `__dirname`/`__filename` are unavailable in ESM `.mts`; use `fileURLToPath(import.meta.url)`.',
    'code',
    false,
    isMtsFile,
  ),
  defRule(
    'no-deprecated-new-buffer',
    'security',
    /\bnew\s+Buffer\s*\(/u,
    'Deprecated `new Buffer()` constructor is unsafe; use `Buffer.from()` or `Buffer.alloc()`.',
  ),
  defRule(
    'no-deprecated-substr',
    'modern-node',
    /\.substr\s*\(/u,
    '`.substr()` is deprecated; use `.slice()`.',
  ),
  defRule(
    'no-global-isnan-isfinite',
    'modern-node',
    /(?<![\w.$])(?:isNaN|isFinite)\s*\(/u,
    'Avoid coercive global `isNaN()`/`isFinite()`; use `Number.isNaN()` or `Number.isFinite()`.',
    'code',
    true,
  ),
  defRule(
    'no-process-exit-in-lib',
    'error-hygiene',
    /\bprocess\.exit\s*\(/u,
    'Avoid `process.exit()` in library/check modules; return a status code or set `process.exitCode`.',
    'code',
    false,
    isLibOrCheckFile,
  ),
  defRule(
    'no-process-chdir',
    'security',
    /\bprocess\.chdir\s*\(/u,
    'Avoid mutating process working directory with `process.chdir()`; pass `cwd` explicitly.',
  ),
  defRule(
    'no-promise-race',
    'error-hygiene',
    /\bPromise\.race\s*\(/u,
    'Avoid `Promise.race()` without explicit cancellation; use `AbortController` or a guarded settlement helper.',
  ),
  defRule(
    'no-spawn-shell-true',
    'security',
    /\bshell\s*:\s*true\b/u,
    'Avoid `shell: true` in process spawns (command injection risk); pass an argument array directly.',
  ),
  defRule(
    'no-hardcoded-tmp-path',
    'security',
    /['"`]\/tmp\/[^'"`\s]+['"`]/u,
    'Avoid hardcoded `/tmp/...` paths; use `os.tmpdir()`.',
    'code-with-strings',
    false,
    undefined,
    FLAG_ALLOW_STRING_START,
  ),
  defRule(
    'no-env-mutation-in-source',
    'immutability',
    /\bprocess\.env(?:\.[A-Z0-9_]+|\[['"][^'"\n]+['"]\])\s*=(?!=)/u,
    'Avoid mutating global `process.env` in library/check source; pass an explicit `env` object.',
    'code',
    false,
    isSourceOrCheckFile,
  ),
  defRule(
    'no-legacy-object-patterns',
    'modern-node',
    /\bObject\.assign\s*\(\s*\{\s*\}\s*,|\bObject\.prototype\.hasOwnProperty\.call\b|\.hasOwnProperty\s*\(|\bArray\.prototype\.slice\.call\b/u,
    'Use modern ES idioms (`{ ...a }`, `Object.hasOwn()`, `Array.from()`) instead of legacy Object/Array prototype calls.',
  ),
  defRule(
    'no-todo-fixme-markers',
    'tooling',
    /(?:\/\/|\/\*|\*)\s*(?:TODO|FIXME|HACK|XXX)\s*[:(]/u,
    'Resolve or track `TODO`/`FIXME`/`HACK`/`XXX` markers before committing.',
    'comments',
    false,
    undefined,
    FLAG_MATCH_COMMENTS,
  ),
  defRule(
    'no-for-in-loop',
    'v8-perf',
    /\bfor\s*\(\s*(?:const|let|var)\s+[^;)]*\bin\b/u,
    'Avoid `for (... in ...)` (walks prototype chain, slow in V8); iterate with `Object.keys()` or `Object.entries()`.',
  ),
  defRule(
    'no-double-type-cast',
    'type-safety',
    /\bas\s+unknown\s+as\b/u,
    'Avoid `as unknown as` double type assertions; narrow with a type guard or `Object.entries()`.',
  ),
  defRule(
    'no-split-join-replace',
    'v8-perf',
    /\.split\s*\([^)]+\)\s*\.join\s*\(/u,
    'Avoid `.split(x).join(y)` intermediate array allocation; use `.replaceAll(x, y)`.',
    'code',
    true,
  ),
  defRule(
    'no-math-random-temp-path',
    'security',
    /(?:\.tmp\b|\btemp\w*|\btmp\w*|\bfilename\b)[^\n]*Math\.random\s*\(|Math\.random\s*\([^\n]*(?:\.tmp\b|\btemp\w*|\btmp\w*)/iu,
    'Avoid predictable `Math.random()` for temp filenames; use `randomBytes()` or `randomUUID()` from `node:crypto`.',
    'code-with-strings',
  ),
  defRule(
    'no-foreach-loop',
    'v8-perf',
    /\.forEach\s*\(/u,
    'Prefer cached-length indexed `for (let i = 0, { length } = arr; i < length; i += 1)` for arrays (or `for (... of ...)` for `Set`/`Map` iterables) over `.forEach()`.',
    'code',
    true,
  ),
  defRule(
    'no-legacy-escape-unescape',
    'security',
    /(?<![\w.$])(?:escape|unescape)\s*\(/u,
    'Avoid deprecated global `escape()`/`unescape()` (or shadowing them); use `encodeURIComponent()` / `escapeHtml()`.',
  ),
  defRule(
    'no-buffer-alloc-unsafe',
    'security',
    /\bBuffer\.allocUnsafe(?:Slow)?\s*\(/u,
    'Avoid `Buffer.allocUnsafe()` (uninitialized memory exposure); use `Buffer.alloc()`.',
  ),
  defRule(
    'no-inplace-reverse',
    'immutability',
    /\.reverse\s*\(/u,
    'Avoid in-place `.reverse()` mutation; use `.toReversed()`.',
    'code',
    true,
  ),
  defRule(
    'no-inplace-splice',
    'immutability',
    /\.splice\s*\(/u,
    'Avoid in-place `.splice()` mutation; use `.toSpliced()` or `.filter()`.',
  ),
  defRule(
    'no-global-parseint-parsefloat',
    'modern-node',
    /(?<![\w.$])(?:parseInt|parseFloat)\s*\(/u,
    'Use `Number.parseInt()` / `Number.parseFloat()` instead of global `parseInt()`/`parseFloat()`.',
    'code',
    true,
  ),
  defRule(
    'no-weak-crypto-hash',
    'security',
    /\bcreateHash\s*\(\s*['"](?:md5|sha1)['"]\s*\)|\bcreate(?:De)?[Cc]ipher\s*\(/u,
    'Avoid weak `md5`/`sha1` hashes and deprecated `createCipher`/`createDecipher`; use `sha256`/`sha512` or `createCipheriv`.',
    'code-with-strings',
  ),
  defRule(
    'no-async-promise-executor',
    'error-hygiene',
    /\bnew\s+Promise\s*\(\s*async\b/u,
    'Avoid `new Promise(async ...)` executors (swallows rejected errors); use an `async` function directly.',
  ),
  defRule(
    'no-boxed-primitive-constructors',
    'v8-perf',
    /\bnew\s+(?:String|Number|Boolean|Object|Array)\s*\(/u,
    'Avoid boxed constructors (`new String/Number/Boolean/Object/Array()`); use literals or `Array.from()`.',
  ),
  defRule(
    'no-proto-property-access',
    'v8-perf',
    /\.__proto__\b/u,
    'Avoid `.__proto__` access/mutation (V8 deopt & prototype pollution); use `Object.getPrototypeOf()` or `Object.create(null)`.',
  ),
  defRule(
    'no-deprecated-url-parse',
    'security',
    /\burl\.parse\s*\(|\bnew\s+url\.Url\s*\(/u,
    'Deprecated `url.parse()` has host-confusion risks; use the WHATWG `new URL()` constructor.',
  ),
  defRule(
    'no-deprecated-fs-rmdir-recursive',
    'modern-node',
    /\brmdir(?:Sync)?\s*\([^)]*\brecursive\s*:\s*true|\bfs\.exists\s*\(/u,
    'Use `rmSync`/`rm` instead of `rmdir(..., { recursive: true })` and `existsSync`/`access` instead of `fs.exists()`.',
  ),
  defRule(
    'no-deprecated-node-builtins',
    'modern-node',
    /\bfrom\s+['"](?:node:)?(?:punycode|domain|sys)['"]/u,
    'Avoid deprecated Node built-in modules (`punycode`, `domain`, `sys`).',
    'code-with-strings',
  ),
  defRule(
    'no-instanceof-array',
    'type-safety',
    /\binstanceof\s+Array\b/u,
    'Avoid `instanceof Array` (breaks across realms); use `Array.isArray()`.',
    'code',
    true,
  ),
  defRule(
    'no-new-date-gettime',
    'v8-perf',
    /\bnew\s+Date\s*\(\s*\)\.getTime\s*\(\s*\)|\+\s*new\s+Date\s*\(\s*\)/u,
    'Avoid allocating `new Date()` just to read epoch ms; use `Date.now()`.',
    'code',
    true,
  ),
  defRule(
    'no-redundant-boolean-ternary',
    'modern-node',
    /\?\s*true\s*:\s*false\b|\?\s*false\s*:\s*true\b/u,
    'Avoid redundant `? true : false` / `? false : true`; use `Boolean(x)` or `!x`.',
    'code',
    true,
  ),
  ...EXTRA_SOURCE_INVARIANT_RULES,
  ...PASS4_SOURCE_INVARIANT_RULES,
  ...PASS5_SOURCE_INVARIANT_RULES,
  ...PASS6_SOURCE_INVARIANT_RULES,
  ...PASS7_SOURCE_INVARIANT_RULES,
  ...PASS8_SOURCE_INVARIANT_RULES,
  ...PASS9_SOURCE_INVARIANT_RULES,
  ...PASS10_SOURCE_INVARIANT_RULES,
  ...PASS11_SOURCE_INVARIANT_RULES,
  ...EXTENDED_SOURCE_INVARIANT_RULES,
] as const

// Skips files with none of the 1,220 rule keywords in a single fast pass.
export const INVARIANT_PREFILTER_RE =
  /\b(?:any|var|delete|throw|isNaN|isFinite|Buffer|SlowBuffer|TODO|FIXME|HACK|XXX|parseInt|parseFloat|escape|unescape|atob|btoa|(?:encode|decode)URI(?:Component)?|queueMicrotask|crc32|create(?:Read|Write)Stream|createHash|createHmac|createSign|createVerify|create(?:De)?[Cc]ipheriv|create(?:De)?[Cc]ipher|create(?:Private|Public|Secret)Key|pbkdf2(?:Sync)?|scrypt(?:Sync)?|hkdf(?:Sync)?|timingSafeEqual|randomBytes|randomInt|randomFill(?:Sync)?|randomUUID|getRandomValues|generateKey(?:Pair)?(?:Sync)?|getDiffieHellman|oaepHash|checkServerIdentity|RSA_PKCS1_PADDING|setFips|secureProtocol|httpOnly|ignoreExpiration|formData|(?:gzip|gunzip|deflate|inflate|brotliCompress|brotliDecompress)Sync|styleText|stripVTControlCharacters|isDeepStrictEqual|getEventListeners|rmdir(?:Sync)?|readFileSync|writeFile(?:Sync)?|appendFile(?:Sync)?|mkdtemp(?:Sync)?|readdir(?:Sync)?|chmod(?:Sync)?|lchmod(?:Sync)?|lchown(?:Sync)?|lutimes(?:Sync)?|ftruncate(?:Sync)?|mkdir(?:Sync)?|utimes(?:Sync)?|symlink(?:Sync)?|copyFile(?:Sync)?|rename(?:Sync)?|truncate(?:Sync)?|watchFile|unwatchFile|windowsHide|structuredClone|AbortSignal|delay|dangerouslySetInnerHTML|GIT_SSL_NO_VERIFY|punycode|domain|sys|querystring|with|void|global|reject|pseudoRandomBytes|NaN|npx|bunx|dlx|eval|debugger|enum|namespace|rejectUnauthorized|NODE_TLS_REJECT_UNAUTHORIZED|SSLv2|SSLv3|TLSv1|alert|prompt|keyof|Partial|Required|Readonly|NonNullable|Record|Pick|Omit|Exclude|Extract|Awaited|Uppercase|Lowercase|Capitalize|Uncapitalize|ReadonlyArray|ReadonlySet|ReadonlyMap|ReturnType|Parameters|ConstructorParameters|InstanceType|ThisParameterType|OmitThisParameter|NoInfer)\b|\.(?:sort|substr|reverse|splice|copyWithin|forEach|split|indexOf|lastIndexOf|concat|apply|trimLeft|trimRight|getYear|setYear|toGMTString|__defineGetter__|__defineSetter__|__lookupGetter__|__lookupSetter__|length|filter|flat|slice|findIndex|charAt|charCodeAt|codePointAt|fill|prototype|innerHTML|outerHTML|srcdoc|insertAdjacentHTML|createContextualFragment|protocol|addEventListener|removeEventListener|abort|encodeInto|setHeader|localeCompare|match|search|writeHeader|repeat|padStart|padEnd|equals|setMaxListeners|kill|postMessage|toReversed|toSorted|toSpliced|with|subarray|encode|normalize|setFromBase64|setFromHex|anchor|big|blink|bold|fixed|fontcolor|fontsize|italics|link|small|strike|sub|sup)\b|\.(?:isSubsetOf|isSupersetOf|difference|symmetricDifference|union|intersection|isDisjointFrom)\s*\(|\.headers\.(?:get|set|has|delete|append)\b|\.subtle\.digest\s*\(|\.(?:on|once|off|emit|addListener|removeListener)\s*\(\s*['"]['"]|catch\s*(?:\([^)]*\))?\s*\{|\.catch\s*\(|eslint-disable|oxlint-disable|eslint-env|@ts-(?:ignore|nocheck|expect-error)\b|@flow\b|istanbul\s+ignore\b|\/\*\s*global\s+[A-Za-z_$]|\/\/\/\s*<reference\b|(?:NOCOMMIT|nocommit|DO NOT SUBMIT|do not submit|tslint:disable|jshint\s|jslint\s|biome-ignore|prettier-ignore)|(?:from|import)\s+['"]\.\.?\/|\bimport\s+\{\s*\}\s+from\b|\bfrom\s+['"](?:['"]|\.\/?['"]|[^'"]*node_modules\/|(?:(?:fs|path|os|crypto|child_process|url|util|stream|http|https|net|tls|dns|zlib|events|buffer|timers|worker_threads|perf_hooks|readline|module|v8|vm|tty|inspector|async_hooks)(?:\/[a-z]+)?|assert\/strict|(?:node:)?assert)['"])|\bimport\s*\(\s*['"]['"]|(?:^|\n)[ \t]*import\s+(?!type\b)[^;\n]*?\bfrom\s+['"][^'"]+['"][^\n]*\n(?:[^\n]*\n){0,8}[ \t]*import\s+(?!type\b)|__(?:dirname|filename)|\bimport\.meta\.(?:url\s*\+|resolve\s*\()|\bassert\s*\{\s*type\s*:|['"]use strict['"]|process\.(?:exit|exitCode|chdir|env|binding|_linkedBinding|umask|abort|assert|emitWarning|nextTick|openStdin|reallyExit|EventEmitter|mainModule|hrtime|kill|dlopen|_debugProcess|_debugEnd|_startProfilerIdleNotifier|_stopProfilerIdleNotifier|_getActiveHandles|_getActiveRequests|_rawDebug)|Promise(?:\.(?:race|withResolvers|try|(?:all|any|allSettled)\s*\(\s*(?:\[|null|undefined|\d+|true|false)|resolve\s*\(\s*(?:\)\s*\.then|Promise\.resolve\b)|(?:resolve|reject)\s*\(\s*await\b)|<\s*Promise<)|\bawait\s+(?:await\b|Promise\.resolve\b|['"\d]|(?:true|false|null|undefined)\b)|\bfunction\*|\(\s*async\s*\(\s*\)\s*=>\s*\{\s*\}|\b(?:if|while)\s*\(\s*Boolean\s*\(|\bif\s*\(\s*(?:true|false|0|null|undefined|['"]['"])\s*\)\s*\{|\bif\s*\([^)\n]+\)\s*\{\s*\}|\bwhile\s*\(\s*(?:false|0|null|undefined)\s*\)\s*\{|\b(?:while\s*\(\s*true\s*\)|do)\s*\{\s*break\b|\bfor\s*\(\s*;\s*;\s*\)\s*\{\s*\}|\bof\s+(?:\[\s*\]|['"]['"])\s*\)|\bBoolean\s*\(\s*(?:true|false|null|undefined|0|1)\s*\)|\b(?:Boolean|String|Number)\s*\(\s*(?:Boolean|String|Number)\s*\(|!!\s*Boolean\s*\(|shell\s*:\s*true|\/tmp\/|(?:Object|Reflect)\.(?:assign|create|setPrototypeOf|getPrototypeOf|fromEntries|freeze|seal|preventExtensions|isFrozen|isSealed|isExtensible|hasOwn|ownKeys|has|groupBy|defineMetadata|deleteProperty|defineProperty|defineProperties|construct|getOwnPropertyDescriptor\b|get\s*\(|set\s*\(|is\s*\(|getOwnPropertyNames|getOwnPropertySymbols|getOwnPropertyDescriptors|(?:keys|values|entries)\s*\(\s*(?:\{\s*(?:\}|__proto__)|\[\s*\]|null\b|undefined\b))|\bProxy\.revocable\s*\(|\bMap\.groupBy\s*\(|hasOwnProperty|Array\.(?:prototype\.slice\.call|from\b|fromAsync\b|of\s*\(\s*\)|isArray\s*\(\s*(?:\[|\{|null|undefined|true|false|\d+))|\bArrayBuffer\.isView\s*\(|(?:Uint8|Int32|Float64|Float32|Float16|Int8|Int16|Uint16|Uint32|BigInt64|BigUint64)Array\.(?:from(?:Base64|Hex)?|of)\b|\bIterator\.from\s*\(|\bAtomics\.(?:wait|isLockFree)|\bfor\s*\([^;)]*\bin\b|\bin\s+(?:null|undefined|\d+|true|false)\b|\bas\s+(?:unknown\s+as|const\s+as|never|string|number|boolean)\b|Math\.(?:random|pow|abs|min|max|floor|ceil|round|trunc|sqrt|cbrt|log|log2|log10|log1p|expm1|sign|imul|hypot|clz32|fround|f16round|sumPrecise|exp|sin|cos|tan|asin|acos|atan|atan2|sinh|cosh|tanh|asinh|acosh|atanh)|\bnew\s+(?:Promise|String|Number|Boolean|Object|Array|Date|RegExp|Symbol|BigInt|Function|Math|JSON|Reflect|Atomics|Set|Map|WeakMap|WeakSet|WeakRef|FinalizationRegistry|Proxy|DOMException|Worker|URL|URLPattern|URLSearchParams|TextEncoder|TextDecoder|Intl\.|AggregateError|DataView|DatabaseSync|Request|Response|Headers|FormData|Blob|File|AbortController|EventTarget|(?:Compression|Decompression|Readable|Writable|Transform)Stream|(?:Custom|Message)?Event|BroadcastChannel|MessageChannel|(?:Shared)?ArrayBuffer|(?:Uint8|Int8|Uint16|Int16|Uint32|Int32|Float32|Float64|BigInt64|BigUint64)Array|stream\.Stream|url\.Url)\b|\bURL\.(?:canParse|parse|createObjectURL|revokeObjectURL)\s*\(|\bResponse\.(?:redirect|json)\s*\(|\bnew\s+(?:Type|Range|Syntax|Reference)?Error\s*\(\s*(?:new\s+|['"]['"]\s*\)|\)|undefined\s*\))|\bError\.(?:captureStackTrace|isError)\s*\(|\.__proto__|\[\s*['"]__proto__['"]\s*\]|\.constructor\.prototype\b|\._(?:writableState|readableState)\b|\burl\.(?:parse|resolve|format)\b|\bfs\.(?:exists|promises|F_OK|R_OK|W_OK|X_OK|lchmod|lchmodSync|lchown|lchownSync|lstat|open)\b|\brealpath(?:Sync)?\.native\s*\(|\b(?:fstat|fsync|fdatasync|fchmod|fchown|futimes|close)(?:Sync)?\s*\(\s*-|\b(?:stat|lstat|exists|unlink|rmdir|access|realpath|readlink|rm|readFile|open|cp|link|chown|watch|glob|opendir|statfs|spawn|execFile|exec|fork)(?:Sync)?\s*\(\s*['"]['"]|\brm(?:Sync)?\s*\(\s*['"]\/['"]|\b(?:spawn|execFile)(?:Sync)?\s*\([^)\n]*\b(?:timeout\s*:\s*-|maxBuffer\s*:\s*0\b)|\bchannel\s*\(\s*['"]['"]|\bevents\.(?:on|once)\s*\(|\bscheduler\.wait\s*\(|\bpath\.(?:_makeLong|(?:posix\.|win32\.)?(?:join|resolve|relative|basename|dirname|extname|isAbsolute|format|parse|toNamespacedPath|normalize)\s*\()|\b(?:dns|timers|stream|readline)\.promises\b|\bdns\.(?:lookup|setServers|resolve(?:4|6|Cname|Mx|Txt|Srv)?)\s*\(|\bnet\.isIP|\breadline\.clearLine\b|\bperformance\.(?:mark|measure|clearMarks|clearMeasures|now)\b|\bRegExp\.|\bEventEmitter\.listenerCount\b|\bcrypto\.(?:fips|createCredentials|prng|rng|DEFAULT_ENCODING|setEngine|getFips|hash)\b|\bhttps?\.(?:createClient|globalAgent|STATUS_CODES)\b|\btty\.setRawMode\b|\btls\.createSecurePair\b|\bzlib\.Z_|\btimers\.(?:enroll|unenroll|active)\b|\bvm\.(?:runInThisContext|runInNewContext|runInContext|compileFunction)\b|\bJSON\.(?:stringify\s*\(|parse\s*\(\s*(?:\)|['"](?:null|true|false|undefined|NaN|Infinity|\{\}|\[\]|\{|\[|\}|\]|)['"]|undefined\b))|\bDate\.(?:parse\s*\(\s*['"]['"]|UTC\s*\(\s*\)|now\s*\(\s*\)\s*<\s*0)|\bBigInt\s*\(\s*\d+(?:\.\d+|n)|\bdocument\.(?:write|execCommand|cookie)|\bwindow\.(?:event|escape|unescape|execScript|open)\b|\blocation\.(?:href|assign|replace)\b|\bIntl\.(?:v8BreakIterator|[A-Za-z]+\.supportedLocalesOf)\b|\bModule\._(?:extensions|resolveFilename)\b|\bdeclare\s+global\s*\{|\bfetch\s*\((?:\s*['"]http:\/\/|[^,\n]+,\s*\{)|['"](?:https?|postgres|postgresql|mysql|mongodb(?:\+srv)?|redis|amqps?|ftp|sftp):\/\/(?:[^/\s'"@]+:[^/\s'"@]+@|169\.254\.169\.254\b|metadata\.google\.internal\b)|['"]http:\/\/(?:registry\.npmjs\.org\b|\[fd00:ec2::254\]|100\.100\.100\.200\b|192\.0\.0\.192\b|169\.254\.170\.2\b|metadata\.tencentyun\.com\b)|['"]tcp:\/\/(?:0\.0\.0\.0|127\.0\.0\.1|localhost):2375\b|['"](?:ws|ldap|telnet|gopher|tftp|dict|rsh):\/\/|\bhost\s*:\s*['"]0\.0\.0\.0['"]|\bexec(?:Sync)?\s*\(\s*`|Access-Control-Allow-Origin|[Ff]rame-[Oo]ptions|[Rr]eferrer-[Pp]olicy|[Tt]ransport-[Ss]ecurity|credential\.helper|'unsafe-(?:eval|inline)'|SameSite=None|StrictHostKeyChecking=no|strict-ssl=false|npm_config_strict_ssl|['"]--privileged['"]|\b(?:alg|algorithm|algorithms)\s*:\s*(?:\[\s*)?['"][Nn][Oo][Nn][Ee]['"]|\b(?:query|execute)\s*\(\s*`|\bcurl\s+|['"]--insecure['"]|--no-check-certificate|--ignore-scripts=false|\bhref\s*=\s*['"][Jj][Aa][Vv][Aa][Ss][Cc][Rr][Ii][Pp][Tt]:|['"](?:Bearer\s+eyJ|Basic\s+[A-Za-z0-9+/]{12}|(?:AKIA|ASIA)[0-9A-Z]{16}|(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{30}|npm_[A-Za-z0-9]{20,}|xox[baprs]-[0-9A-Za-z-]{15,}|xapp-\d-|[rs]k_live_[0-9A-Za-z]{16,}|whsec_[A-Za-z0-9]{24}|SG\.[A-Za-z0-9_-]{16}|SK[0-9a-f]{32}|key-[0-9a-f]{32}|sk-(?:proj-|ant-|or-v1-|svcacct-|[A-Za-z0-9]{20})|AIza[0-9A-Za-z_-]{30}|ya29\.[A-Za-z0-9_-]{30}|gl(?:pat|rt|dt|oas|cbt|ft|ptt|imt)-[A-Za-z0-9_-]{18}|pypi-[A-Za-z0-9_-]{20}|hf_[A-Za-z0-9]{20}|lin_api_[A-Za-z0-9]{20}|vcp_[A-Za-z0-9]{20}|sb_secret_[A-Za-z0-9_-]{20}|do[por]_v1_[0-9a-f]{64}|dapi[0-9a-f]{32}|shp(?:at|ca|pa|ss)_[0-9a-f]{32}|dckr_pat_[A-Za-z0-9_-]{24}|hv[sb]\.[A-Za-z0-9_-]{20}|pscale_(?:tkn|pw)_[A-Za-z0-9_-]{24}|sntry[su]_[A-Za-z0-9_=-]{24}|glsa_[A-Za-z0-9_]{24}|phx_[A-Za-z0-9]{24}|re_[A-Za-z0-9_]{24}|rubygems_[0-9a-f]{40}|AGE-SECRET-KEY-1|cfut_[A-Za-z0-9_-]{24}|pul-[0-9a-f]{40}|xai-[A-Za-z0-9]{24}|gsk_[A-Za-z0-9]{24}|r8_[A-Za-z0-9]{24}|pplx-[0-9a-f]{32}|dp\.(?:st|pt|sa|scim)\.|ntn_[0-9A-Za-z]{30}|CCIPAT_[A-Za-z0-9_]{24}|glc_[A-Za-z0-9_=+-]{24}|sbp_[0-9a-f]{32}|nfp_[A-Za-z0-9]{30}|rnd_[A-Za-z0-9]{24}|napi_[A-Za-z0-9]{30}|sq0(?:atp|csp)-|EAA[0-9A-Za-z]{40}|tskey-(?:auth|api|client)-|figd_[A-Za-z0-9_-]{32}|lsv2_(?:pt|sk)_[0-9a-f]{32}|pcsk_[A-Za-z0-9_]{32}|tvly-(?:dev-|prod-)?[A-Za-z0-9]{24}|e2b_[0-9a-f]{32}|csk-[A-Za-z0-9]{32}|fw_[A-Za-z0-9]{24}|NRAK-[A-Z0-9]{24}|dt0c01\.[A-Z0-9]{24}|rzp_live_[A-Za-z0-9]{14}|FLWSECK-[0-9a-f]{32}|bkua_[0-9a-f]{40}|sk_[0-9a-f]{48}|pa-[A-Za-z0-9_-]{32}|wandb_v1_[A-Za-z0-9_-]{30}|ATATT3xFfGF0|ATBB[A-Za-z0-9_-]{30}|2\/\d{15,}\/\d{15,}:|pat[A-Za-z0-9]{14}\.[0-9a-f]{64}|PMAK-[0-9a-f]{24}|pat-(?:na1|eu1)-[0-9a-f]{8}|dG9r:[0-9a-f]{40}|pk_\d{6,}_[A-Z0-9]{32}|sdk-[0-9a-f]{8}-[0-9a-f]{4}|sl\.[A-Za-z0-9_-]{80}|tfp_[A-Za-z0-9_-]{40}|sk\.eyJ[A-Za-z0-9_-]{40}|access-production-[0-9a-f]{8}|ABSK[A-Za-z0-9+/=]{32}|xkeysib-[0-9a-f]{64}|lin_oauth_[0-9a-f]{64}|oy2[a-z0-9]{43}|cio[A-Za-z0-9]{32}|CLOJARS_[0-9a-f]{60}|fo1_[A-Za-z0-9_-]{40}|fm1[ar]_[A-Za-z0-9+/=]{40}|vercel_blob_rw_[A-Za-z0-9]{8}|sq[upa]_[0-9a-f]{40}|rdme_[a-z0-9]{70}|CFPAT-[A-Za-z0-9_-]{43}|hcaik_01[A-Za-z0-9]{50}|xaat-[0-9a-f]{8}-[0-9a-f]{4}|signkey-prod-[0-9a-f]{64}|tr_prod_[A-Za-z0-9]{20}|pnu_[A-Za-z0-9]{36}|ops_eyJ[A-Za-z0-9+/=_-]{80}|DefaultEndpointsProtocol=https?;AccountName=|fmu1-[0-9a-f]{8}-[0-9a-f]{32}|AKCp[A-Za-z0-9]{65}|cmVmdGtuOjAx:[A-Za-z0-9+/=]{50}|[A-Za-z0-9]{14}\.atlasv1\.[A-Za-z0-9_-]{60}|pat\.[A-Za-z0-9]{22}\.[0-9a-f]{24}|st\.[0-9a-f]{24}\.[0-9a-f]{32}|dose[0-9a-f]{32}|\d{8,10}:AA[A-Za-z0-9_-]{33}|v1\.0-[0-9a-f]{24}-[0-9a-f]{100}|EZAK[A-Za-z0-9]{54}|duffel_live_[A-Za-z0-9_-]{40}|cal_live_[0-9a-f]{32}|tgp_v1_[A-Za-z0-9_-]{40}|jina_[0-9a-f]{32}[A-Za-z0-9_-]{10}|bb_live_[A-Za-z0-9_-]{24}|secret-live-[0-9a-f]{8}-[0-9a-f]{4}|cloudinary:\/\/\d+:|s\.[A-Za-z0-9]{24}['"]|https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/|https:\/\/hooks\.slack\.com\/services\/)|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\.open\s*\([^,\n]+,[^,\n]+,\s*false\s*\)|\btypeof\s+|\binstanceof\s+(?:Array|Buffer|String|Number|Boolean|Symbol|BigInt)\b|\b(?:null|undefined|true|false|\d+)\s+instanceof\b|![A-Za-z_$][\w$.]*\s+(?:instanceof|in)\b|!+\s*(?:true\b|false\b|[.;,)\]])|\?\s*(?:['"][^'"\n]+['"]|\d+|true|false|null|undefined)\s*:|\?[ \t]*[A-Za-z_$][\w$]*[ \t]*:[ \t]*[A-Za-z_$]|\?\?|\b(?:false\s*&&|true\s*\|\|)|\+\+|--|~~|(?:^|[^!=<>])==(?!=)|(?:^|[^!])!=(?!=)|[!=]==\s*-0(?![.\d])|\b(?:true|false)\s*[!=]==\s*(?:true|false)\b|\b(?:null\s*[!=]==\s*undefined|undefined\s*[!=]==\s*null)\b|['"]['"]\s*[!=]==\s*['"]['"]|(?<![.\w$])\d+n?\s*(?:===|!==|<=?|>=?)\s*\d+n?(?![.\w$])|(?<![.\w$])[A-Za-z_$][\w$]*\s*(?:===|!==|<=?|>=?|[|&^/-]|\|\||&&)\s*[A-Za-z_$][\w$]*(?![.\w$(])|(?:^|\n)[ \t]*[A-Za-z_$][\w$]*\s*=\s*[A-Za-z_$][\w$]*\s*;?[ \t]*(?:\r?\n|$)|(?<![\w.$])0[0-7]{2,}\b|\b0o?(?:777|666)\b|\b(?:null|undefined)\s*[<>]=|[<>]=\s*(?:null|undefined)\b|\b(?:true|false)\s*[+\-*/]|(?<![\w$])\+\s*(?:true|false)\b|(?:[&^/%*+-]|<<|>>)\s*0(?![.\dxbo])|&\s*-1(?![.\dxbo])|[%*/]\s*1(?![.\dxbo/])|\bInfinity\s*[/-]\s*Infinity\b|\*\*\s*[01](?![.\d])|\bset(?:Timeout|Interval|Immediate)\s*\(|\bconsole\.(?:debug|trace|dir|dirxml|table|time|timeEnd|timeLog|assert|profile|profileEnd|timeStamp|countReset|clear|group|groupCollapsed|groupEnd|count)\s*\(|\bconsole\.(?:log|warn|error|info)\s*\(\s*(?:\)|undefined\b)|\b(?:test|it|describe)\.(?:only|skip)\s*\(|%(?:OptimizeFunctionOnNextCall|NeverOptimizeFunction|HaveSameMap|DebugPrint|CollectGarbage)\s*\(|\bos\.(?:platform|arch|tmpDir|getNetworkInterfaces|setPriority|uptime|freemem|totalmem)\b|\barguments\.(?:callee|caller)\b|\brequire\.(?:cache|extensions|main)\b|\bmodule\.exports\b|\bexports\.[A-Za-z_$]|\bexport\s*(?:=|\{\s*\}|default\s+(?:class\s*\{\s*\}|undefined\b|null\b|-?Infinity\b))|=\s*require\s*\(|\bconstructor\s*\((?:[^)\n]*\b(?:public|private|protected)\b|\s*\)\s*\{\s*\})|\butil\.(?:is[A-Z]|_extend|log|print|puts|debug|error|inherits|debuglog|format|inspect|types\.is)|\b(?:const|let)\s+(?:\{\s*\}|\[\s*\])\s*=|\belse\s*\{\s*\}|\bfinally\s*\{|\bswitch\s*\([^)\n]+\)\s*\{\s*(?:\}|default\s*:\s*\})|\btry\s*\{\s*\}|\bwhile\s*\([^)\n]+\)\s*\{\s*\}|\bdo\s*\{\s*\}\s*while\s*\(|\binterface\s+[A-Za-z_$][\w$]*\s*(?:\{\s*\}|extends\b)|\bclass\s+[A-Za-z_$][\w$]*\s+extends\b|\btype\s+[A-Za-z_$][\w$]*\s*=\s*[A-Za-z_$][\w$]*\s*(?:;|\r?\n|$)|\{\s*cause\s*:\s*(?:undefined|null)\s*\}|\breturn\s+true\b|\b(?:while|for)\s*\([^)\n]+\)\s*;|\bmode\s*:\s*['"]|['"](?:binary|ucs-?2|utf-8|ascii)['"]|['"]['"]\.(?:toLowerCase|toUpperCase|toLocale(?:Lower|Upper)Case|trim|trimStart|trimEnd|slice|substring|split|startsWith|endsWith|includes|at|match|search|isWellFormed|toWellFormed|replace(?:All)?)\s*\(|\.replaceAll\s*\(\s*(?:\/|['"])|\.replace\s*\(\s*['"]|\.trim\s*\(\s*\)\.trim|\.(?:startsWith|endsWith|includes)\s*\(\s*['"]['"]\s*\)|\.join\s*\(\s*undefined\s*\)|\.toFixed\s*\(\s*(?:-|10[1-9]|1[1-9]\d|[2-9]\d\d)|\.toPrecision\s*\(\s*0\s*\)|\.toExponential\s*\(\s*-|\.toString\s*\(\s*(?:0|1|37|64|100)\s*\)|\.compile\s*\(\s*['"]|\.test\s*\(\s*\)|\.size\s*<\s*0\b|\.getTime\s*\(\s*\)\s*-\s*0\b|\.at\s*\(\s*0\s*\)|\.substring\s*\(\s*0\s*\)|[)>}]\[\]|:\s*(?:String|Number|Boolean|Symbol|Object|Function)\b|\bextends\s+(?:any|unknown)\s*>|\b(?:string|number|boolean|null|undefined|unknown|void)\s*\|\s*(?:string|number|boolean|null|undefined|unknown|void)\b|\bnever\s*[&|]|[&|]\s*never\b|\bunknown\s*[|&]|[|&]\s*unknown\b|\breadonly\s+readonly\b|\.map\s*\(|,\s*\.\.\.|\[\s*\.\.\.\s*\[\s*\]\s*\]|\{\s*\.\.\.\s*\{\s*\}\s*\}|\bString\.(?:fromCharCode|fromCodePoint|raw)\b|\bString\s*\(\s*['"]|\bNumber\.(?:isInteger|isSafeInteger|isNaN|isFinite)\s*\(\s*(?:\d|NaN\b|-?Infinity\b|Number\.)|\bNumber\.parse(?:Int|Float)\s*\(\s*['"]['"]|\bNumber\s*\(\s*(?:\d|NaN|undefined)|\.(?:toLowerCase|toUpperCase)\s*\(\s*\)\.(?:toLowerCase|toUpperCase)|\.(?:then|finally)\s*\(\s*(?:(?:null|undefined)\s*,|\)|\(\s*\)\s*=>\s*\{\s*\}\s*\))|;;|\?\.(?:[A-Za-z_$][\w$]*!(?!=)|\([^)\n]*\)!)|\[\s*\]\.(?:every|some|map|filter|reduce|reduceRight|find|flatMap|findIndex|findLast|findLastIndex|join|includes|indexOf|lastIndexOf|at|toSpliced|toString|toLocaleString|entries|keys|values)\s*\(/u
