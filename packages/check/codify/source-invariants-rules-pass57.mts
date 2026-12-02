/**
 * @file Pass 57 (Loops 1,121–1,140) authored-source Code-is-Law invariants:
 *   Node 26 Crypto KDF/Cipher/HMAC/Random guards, empty `Buffer` comparisons/
 *   concatenation, empty `URLSearchParams`/`Headers` array conversions,
 *   negative `scheduler.wait()`, `timingSafeEqual(Buffer.alloc(0), ...)`, and
 *   `dns.setServers([''])`.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass57SourceInvariantRuleId =
  | 'no-crypto-createcipheriv-empty-algo'
  | 'no-crypto-createhmac-empty-key'
  | 'no-crypto-createsign-empty-algo'
  | 'no-crypto-pbkdf2-zero-iterations'
  | 'no-crypto-pbkdf2-empty-digest'
  | 'no-crypto-randombytes-negative-size'
  | 'no-crypto-createcipheriv-empty-key'
  | 'no-crypto-randomfill-empty-buf'
  | 'no-crypto-scrypt-empty-salt'
  | 'no-crypto-pbkdf2-empty-salt'
  | 'no-crypto-hkdf-empty-algo'
  | 'no-crypto-generatekey-empty-type'
  | 'no-buffer-alloc-zero-equals-empty'
  | 'no-buffer-compare-empty-empty'
  | 'no-buffer-concat-single-empty-alloc'
  | 'no-array-from-empty-urlsearchparams'
  | 'no-array-from-empty-headers'
  | 'no-scheduler-wait-negative-delay'
  | 'no-crypto-timing-safe-equal-empty'
  | 'no-dns-setservers-empty-entry'

export interface Pass57SourceInvariantRule {
  readonly id: Pass57SourceInvariantRuleId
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

function defPass57Rule(
  id: Pass57SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass57SourceInvariantRule {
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

export const PASS57_SOURCE_INVARIANT_RULES: readonly Pass57SourceInvariantRule[] =
  [
    defPass57Rule(
      'no-crypto-createcipheriv-empty-algo',
      'error-hygiene',
      /\bcreate(?:De)?[Cc]ipheriv\s*\(\s*['"]['"]\s*,/u,
      "`createCipheriv('', ...)` / `createDecipheriv('', ...)` always throws.",
      'code-with-strings',
    ),
    defPass57Rule(
      'no-crypto-createhmac-empty-key',
      'security',
      /\bcreateHmac\s*\([^,\n]+,\s*['"]['"]\s*\)/u,
      'Avoid using an empty string key in `createHmac()` (zero key entropy).',
      'code-with-strings',
    ),
    defPass57Rule(
      'no-crypto-createsign-empty-algo',
      'error-hygiene',
      /\bcreate(?:Sign|Verify)\s*\(\s*['"]['"]\s*\)/u,
      "`createSign('')` / `createVerify('')` with an empty algorithm always throws.",
      'code-with-strings',
    ),
    defPass57Rule(
      'no-crypto-pbkdf2-zero-iterations',
      'error-hygiene',
      /\bpbkdf2(?:Sync)?\s*\([^,\n]+,[^,\n]+,\s*0\s*,/u,
      '`pbkdf2` / `pbkdf2Sync` with `0` iterations throws `ERR_OUT_OF_RANGE`.',
    ),
    defPass57Rule(
      'no-crypto-pbkdf2-empty-digest',
      'error-hygiene',
      /\bpbkdf2(?:Sync)?\s*\([^,\n]+,[^,\n]+,[^,\n]+,[^,\n]+,\s*['"]['"]\s*[,)]/u,
      "`pbkdf2` / `pbkdf2Sync` with an empty digest string `''` always throws.",
      'code-with-strings',
    ),
    defPass57Rule(
      'no-crypto-randombytes-negative-size',
      'error-hygiene',
      /\brandomBytes\s*\(\s*-\d+\s*\)/u,
      '`randomBytes()` with a negative length throws `ERR_OUT_OF_RANGE`.',
    ),
    defPass57Rule(
      'no-crypto-createcipheriv-empty-key',
      'security',
      /\bcreate(?:De)?[Cc]ipheriv\s*\([^,\n]+,\s*['"]['"]\s*,/u,
      'Avoid an empty key in `createCipheriv()` / `createDecipheriv()`.',
      'code-with-strings',
    ),
    defPass57Rule(
      'no-crypto-randomfill-empty-buf',
      'v8-perf',
      /\brandomFill(?:Sync)?\s*\(\s*(?:Buffer\.alloc\s*\(\s*0\s*\)|new\s+Uint8Array\s*\(\s*0\s*\))\s*[,)]/u,
      'Filling a zero-length Buffer/TypedArray with `randomFill()` generates zero entropy.',
    ),
    defPass57Rule(
      'no-crypto-scrypt-empty-salt',
      'security',
      /\bscrypt(?:Sync)?\s*\([^,\n]+,\s*['"]['"]\s*,/u,
      'Avoid an empty salt in `scrypt()` / `scryptSync()`; use random per-secret salt bytes.',
      'code-with-strings',
    ),
    defPass57Rule(
      'no-crypto-pbkdf2-empty-salt',
      'security',
      /\bpbkdf2(?:Sync)?\s*\([^,\n]+,\s*['"]['"]\s*,/u,
      'Avoid an empty salt in `pbkdf2()` / `pbkdf2Sync()`; use random per-secret salt bytes.',
      'code-with-strings',
    ),
    defPass57Rule(
      'no-crypto-hkdf-empty-algo',
      'error-hygiene',
      /\bhkdf(?:Sync)?\s*\(\s*['"]['"]\s*,/u,
      "`hkdf('', ...)` / `hkdfSync('', ...)` with an empty digest always throws.",
      'code-with-strings',
    ),
    defPass57Rule(
      'no-crypto-generatekey-empty-type',
      'error-hygiene',
      /\bgenerateKey(?:Pair)?(?:Sync)?\s*\(\s*['"]['"]\s*,/u,
      "`generateKey('')` / `generateKeyPair('')` with an empty key type always throws.",
      'code-with-strings',
    ),
    defPass57Rule(
      'no-buffer-alloc-zero-equals-empty',
      'v8-perf',
      /\bBuffer\.alloc\s*\(\s*0\s*\)\.equals\s*\(\s*Buffer\.alloc\s*\(\s*0\s*\)\s*\)/u,
      '`Buffer.alloc(0).equals(Buffer.alloc(0))` is always constant `true`.',
      'code',
      true,
    ),
    defPass57Rule(
      'no-buffer-compare-empty-empty',
      'v8-perf',
      /\bBuffer\.compare\s*\(\s*Buffer\.alloc\s*\(\s*0\s*\)\s*,\s*Buffer\.alloc\s*\(\s*0\s*\)\s*\)/u,
      '`Buffer.compare(Buffer.alloc(0), Buffer.alloc(0))` is always constant `0`.',
      'code',
      true,
    ),
    defPass57Rule(
      'no-buffer-concat-single-empty-alloc',
      'v8-perf',
      /\bBuffer\.concat\s*\(\s*\[\s*Buffer\.alloc\s*\(\s*0\s*\)\s*\]\s*\)/u,
      'Use `Buffer.alloc(0)` directly instead of `Buffer.concat([Buffer.alloc(0)])`.',
      'code',
      true,
    ),
    defPass57Rule(
      'no-array-from-empty-urlsearchparams',
      'v8-perf',
      /\bArray\.from\s*\(\s*new\s+URLSearchParams\s*\(\s*\)\s*\)/u,
      '`Array.from(new URLSearchParams())` always allocates an empty `[]`.',
      'code',
      true,
    ),
    defPass57Rule(
      'no-array-from-empty-headers',
      'v8-perf',
      /\bArray\.from\s*\(\s*new\s+Headers\s*\(\s*\)\s*\)/u,
      '`Array.from(new Headers())` always allocates an empty `[]`.',
      'code',
      true,
    ),
    defPass57Rule(
      'no-scheduler-wait-negative-delay',
      'error-hygiene',
      /\bscheduler\.wait\s*\(\s*-\d+\s*[,)]/u,
      '`scheduler.wait()` with a negative delay rejects with `ERR_OUT_OF_RANGE`.',
    ),
    defPass57Rule(
      'no-crypto-timing-safe-equal-empty',
      'error-hygiene',
      /\btimingSafeEqual\s*\(\s*Buffer\.alloc\s*\(\s*0\s*\)\s*,/u,
      '`timingSafeEqual(Buffer.alloc(0), x)` throws `ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH` for non-empty `x`.',
    ),
    defPass57Rule(
      'no-dns-setservers-empty-entry',
      'error-hygiene',
      /\bdns\.setServers\s*\(\s*\[\s*['"]['"]\s*\]\s*\)/u,
      "`dns.setServers([''])` throws `ERR_INVALID_IP_ADDRESS`.",
      'code-with-strings',
    ),
  ] as const

export const PASS57_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass57SourceInvariantRuleId, string>
> = Object.freeze({
  'no-crypto-createcipheriv-empty-algo':
    "Prevents guaranteed errors from `createCipheriv('', ...)`",
  'no-crypto-createhmac-empty-key':
    'Blocks zero-entropy empty keys in `createHmac()`',
  'no-crypto-createsign-empty-algo':
    "Prevents guaranteed errors from `createSign('')` / `createVerify('')`",
  'no-crypto-pbkdf2-zero-iterations':
    'Prevents `ERR_OUT_OF_RANGE` from zero-iteration `pbkdf2()`',
  'no-crypto-pbkdf2-empty-digest':
    'Prevents guaranteed errors from empty digest in `pbkdf2()`',
  'no-crypto-randombytes-negative-size':
    'Prevents `ERR_OUT_OF_RANGE` from negative `randomBytes()` lengths',
  'no-crypto-createcipheriv-empty-key':
    'Blocks empty cipher keys in `createCipheriv()`',
  'no-crypto-randomfill-empty-buf':
    'Prevents zero-entropy `randomFill()` calls on empty buffers',
  'no-crypto-scrypt-empty-salt':
    'Blocks empty KDF salts in `scrypt()` / `scryptSync()`',
  'no-crypto-pbkdf2-empty-salt':
    'Blocks empty KDF salts in `pbkdf2()` / `pbkdf2Sync()`',
  'no-crypto-hkdf-empty-algo':
    'Prevents guaranteed errors from empty digest in `hkdf()`',
  'no-crypto-generatekey-empty-type':
    'Prevents guaranteed errors from empty key type in `generateKey()`',
  'no-buffer-alloc-zero-equals-empty':
    'Replaces constant `Buffer.alloc(0).equals(Buffer.alloc(0))` with `true`',
  'no-buffer-compare-empty-empty':
    'Replaces constant `Buffer.compare(Buffer.alloc(0), Buffer.alloc(0))` with `0`',
  'no-buffer-concat-single-empty-alloc':
    'Replaces `Buffer.concat([Buffer.alloc(0)])` with `Buffer.alloc(0)`',
  'no-array-from-empty-urlsearchparams':
    'Replaces `Array.from(new URLSearchParams())` with `[]`',
  'no-array-from-empty-headers':
    'Replaces `Array.from(new Headers())` with `[]`',
  'no-scheduler-wait-negative-delay':
    'Prevents rejected negative delays in `scheduler.wait()`',
  'no-crypto-timing-safe-equal-empty':
    'Prevents length-mismatch errors in `timingSafeEqual(Buffer.alloc(0), x)`',
  'no-dns-setservers-empty-entry':
    "Prevents `ERR_INVALID_IP_ADDRESS` from `dns.setServers([''])`",
})
