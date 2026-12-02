/**
 * @file Pass 13 (Loops 241–260) authored-source Code-is-Law invariants:
 *   cryptographic strength, TLS identity verification, injection/CORS/XSS
 *   defenses, supply-chain script guards, and hardcoded credential bans.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass13SourceInvariantRuleId =
  | 'no-crypto-timing-safe-equal-self'
  | 'no-crypto-random-bytes-zero'
  | 'no-crypto-scrypt-low-cost'
  | 'no-crypto-pbkdf2-low-iterations'
  | 'no-crypto-weak-key-size'
  | 'no-crypto-zero-iv-literal'
  | 'no-crypto-weak-rsa-oaep-hash'
  | 'no-tls-check-server-identity-noop'
  | 'no-url-embedded-credentials'
  | 'no-cors-wildcard-with-credentials'
  | 'no-sql-template-interpolation'
  | 'no-shell-command-curl-pipe-sh'
  | 'no-npm-ignore-scripts-false'
  | 'no-unsafe-href-javascript-uri'
  | 'no-postmessage-wildcard-origin'
  | 'no-document-cookie-direct-write'
  | 'no-xmlhttprequest-sync'
  | 'no-window-open-popup'
  | 'no-hardcoded-jwt-bearer-token'
  | 'no-hardcoded-private-key-pem'

export interface Pass13SourceInvariantRule {
  readonly id: Pass13SourceInvariantRuleId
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

function defPass13Rule(
  id: Pass13SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  allowStringStart = false,
): Pass13SourceInvariantRule {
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
    autoFixable: false,
    fileFilter: undefined,
  }
}

export const PASS13_SOURCE_INVARIANT_RULES: readonly Pass13SourceInvariantRule[] =
  [
    defPass13Rule(
      'no-crypto-timing-safe-equal-self',
      'security',
      /\btimingSafeEqual\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*\1\s*\)/u,
      '`timingSafeEqual(a, a)` comparing a buffer with itself always returns `true` (auth bypass bug).',
    ),
    defPass13Rule(
      'no-crypto-random-bytes-zero',
      'security',
      /\brandomBytes\s*\(\s*0\s*\)/u,
      '`randomBytes(0)` produces zero entropy; request at least 16–32 random bytes.',
    ),
    defPass13Rule(
      'no-crypto-scrypt-low-cost',
      'security',
      /\bscrypt(?:Sync)?\s*\([^)\n]*\b(?:N|cost)\s*:\s*(?:[1-9]\d{0,2}|1024)\b/u,
      '`scrypt` cost parameter `N <= 1024` is too weak; use `N >= 16384`.',
    ),
    defPass13Rule(
      'no-crypto-pbkdf2-low-iterations',
      'security',
      /\bpbkdf2(?:Sync)?\s*\([^,\n]+,[^,\n]+,\s*(?:[1-9]\d{0,3})\s*,/u,
      '`pbkdf2` iteration count `< 10000` is too weak; use `>= 100000` iterations.',
    ),
    defPass13Rule(
      'no-crypto-weak-key-size',
      'security',
      /\bgenerateKeyPair(?:Sync)?\s*\([^)\n]*\bmodulusLength\s*:\s*(?:512|1024)\b/u,
      'RSA `modulusLength` 512/1024 is cryptographically broken; use `>= 2048` or Ed25519.',
    ),
    defPass13Rule(
      'no-crypto-zero-iv-literal',
      'security',
      /\bcreateCipheriv\s*\([^,\n]+,[^,\n]+,\s*Buffer\.alloc\s*\(\s*(?:12|16)\s*\)\s*\)/u,
      'Do not use an all-zero `Buffer.alloc(12|16)` IV in `createCipheriv()`; generate a fresh `randomBytes()` nonce.',
    ),
    defPass13Rule(
      'no-crypto-weak-rsa-oaep-hash',
      'security',
      /\boaepHash\s*:\s*['"](?:md5|sha1)['"]/iu,
      'Avoid weak `md5`/`sha1` RSA-OAEP hashes; use `sha256` or `sha512`.',
      'code-with-strings',
    ),
    defPass13Rule(
      'no-tls-check-server-identity-noop',
      'security',
      /\bcheckServerIdentity\s*:\s*\(\s*\)\s*=>\s*undefined\b/u,
      'Do not bypass TLS hostname verification with `checkServerIdentity: () => undefined`.',
    ),
    defPass13Rule(
      'no-url-embedded-credentials',
      'security',
      /['"]https?:\/\/[^/\s'"@]+:[^/\s'"@]+@/u,
      'Do not embed `user:pass@host` credentials directly inside URLs.',
      'code-with-strings',
      true,
    ),
    defPass13Rule(
      'no-cors-wildcard-with-credentials',
      'security',
      /Access-Control-Allow-Origin['"]?\s*:\s*['"]\*['"][^\n}]{0,120}Access-Control-Allow-Credentials['"]?\s*:\s*['"]true['"]/u,
      "Never combine wildcard `Access-Control-Allow-Origin: '*'` with `Access-Control-Allow-Credentials: 'true'`.",
      'code-with-strings',
      true,
    ),
    defPass13Rule(
      'no-sql-template-interpolation',
      'security',
      /\b(?:query|execute)\s*\(\s*`(?:SELECT|INSERT|UPDATE|DELETE)\b[^`]*\$\{/iu,
      'Avoid SQL template-literal interpolation (`SQL injection` risk); use parameterized queries.',
      'code-with-strings',
    ),
    defPass13Rule(
      'no-shell-command-curl-pipe-sh',
      'security',
      /curl\s+[^'"`\n]*\|\s*(?:ba)?sh\b/u,
      'Avoid piping remote `curl` output directly into `sh`/`bash`.',
      'code-with-strings',
      true,
    ),
    defPass13Rule(
      'no-npm-ignore-scripts-false',
      'security',
      /--ignore-scripts=false\b/u,
      'Do not pass `--ignore-scripts=false` to package managers (lifecycle script execution risk).',
      'code-with-strings',
      true,
    ),
    defPass13Rule(
      'no-unsafe-href-javascript-uri',
      'security',
      /\bhref\s*=\s*['"]javascript:/iu,
      'Avoid `javascript:` URI links (XSS risk).',
      'code-with-strings',
    ),
    defPass13Rule(
      'no-postmessage-wildcard-origin',
      'security',
      /\.postMessage\s*\([^,\n]+,\s*['"]\*['"]\s*\)/u,
      "Avoid wildcard `'*'` targetOrigin in `postMessage()`; specify an explicit origin.",
      'code-with-strings',
    ),
    defPass13Rule(
      'no-document-cookie-direct-write',
      'security',
      /\bdocument\.cookie\s*=/u,
      'Avoid direct `document.cookie` writes in source; set `HttpOnly`/`Secure` cookies server-side.',
    ),
    defPass13Rule(
      'no-xmlhttprequest-sync',
      'v8-perf',
      /\.open\s*\([^,\n]+,[^,\n]+,\s*false\s*\)/u,
      'Avoid synchronous `XMLHttpRequest.open(..., false)` calls; use async `fetch()`.',
    ),
    defPass13Rule(
      'no-window-open-popup',
      'security',
      /\bwindow\.open\s*\(/u,
      'Avoid uncontrolled `window.open()` popups without explicit `noopener,noreferrer` handling.',
    ),
    defPass13Rule(
      'no-hardcoded-jwt-bearer-token',
      'security',
      /['"]Bearer\s+eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/u,
      'Do not hardcode JWT `Bearer` tokens in committed source.',
      'code-with-strings',
      true,
    ),
    defPass13Rule(
      'no-hardcoded-private-key-pem',
      'security',
      /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u,
      'Do not hardcode private key PEM blocks in committed source.',
      'code-with-strings',
      true,
    ),
  ] as const

export const PASS13_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass13SourceInvariantRuleId, string>
> = Object.freeze({
  'no-crypto-timing-safe-equal-self':
    'Prevents auth-bypass bugs from comparing a secret buffer against itself',
  'no-crypto-random-bytes-zero':
    'Prevents zero-entropy `randomBytes(0)` calls in cryptographic code',
  'no-crypto-scrypt-low-cost':
    'Enforces strong `scrypt` memory-hard cost factors (`N >= 16384`)',
  'no-crypto-pbkdf2-low-iterations':
    'Enforces strong PBKDF2 iteration counts (`>= 100000`)',
  'no-crypto-weak-key-size':
    'Blocks broken 512/1024-bit RSA key generation in favor of 2048+/Ed25519',
  'no-crypto-zero-iv-literal':
    'Prevents nonce reuse from zero-filled `Buffer.alloc(12|16)` cipher IVs',
  'no-crypto-weak-rsa-oaep-hash':
    'Blocks weak MD5/SHA1 OAEP hashes in RSA encryption',
  'no-tls-check-server-identity-noop':
    'Prevents TLS hostname verification bypasses via no-op callbacks',
  'no-url-embedded-credentials':
    'Prevents credential leakage in `user:pass@host` URLs',
  'no-cors-wildcard-with-credentials':
    'Blocks invalid wildcard CORS origin combined with credentials',
  'no-sql-template-interpolation':
    'Blocks SQL injection via template-interpolated queries',
  'no-shell-command-curl-pipe-sh':
    'Blocks unverified `curl | sh` remote script execution patterns',
  'no-npm-ignore-scripts-false':
    'Blocks re-enabling untrusted package lifecycle scripts',
  'no-unsafe-href-javascript-uri':
    'Blocks `javascript:` URI cross-site scripting vectors',
  'no-postmessage-wildcard-origin':
    "Prevents cross-origin message leakage via wildcard `postMessage(..., '*')`",
  'no-document-cookie-direct-write':
    'Prevents client-side cookie tampering via direct `document.cookie` writes',
  'no-xmlhttprequest-sync':
    'Prevents main-thread stalls from synchronous `XMLHttpRequest` calls',
  'no-window-open-popup':
    'Blocks uncontrolled `window.open()` popup/reverse-tabnabbing calls',
  'no-hardcoded-jwt-bearer-token':
    'Blocks hardcoded JWT Bearer tokens from entering source files',
  'no-hardcoded-private-key-pem':
    'Blocks hardcoded PEM private keys from entering source files',
})
