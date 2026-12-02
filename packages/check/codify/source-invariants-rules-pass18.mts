/**
 * @file Pass 18 (Loops 341–360) authored-source Code-is-Law invariants:
 *   cloud/SaaS secret token bans, IMDS SSRF protection, cleartext registry &
 *   TLS bypass flags, world-writable permissions, shell interpolation, and
 *   prototype-pollution / DOM sink lockdown.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass18SourceInvariantRuleId =
  | 'no-hardcoded-aws-access-key'
  | 'no-hardcoded-github-token'
  | 'no-hardcoded-npm-token'
  | 'no-hardcoded-slack-token'
  | 'no-hardcoded-stripe-live-key'
  | 'no-aws-imds-metadata-ip'
  | 'no-hardcoded-0000-bind-host'
  | 'no-child-process-exec-interpolated'
  | 'no-npm-registry-http-cleartext'
  | 'no-git-insecure-ssl-verify-false'
  | 'no-curl-insecure-flag'
  | 'no-wget-no-check-certificate'
  | 'no-chmod-world-writable-777'
  | 'no-crypto-weak-hash-uppercase'
  | 'no-crypto-weak-dh-group'
  | 'no-object-assign-prototype-target'
  | 'no-dynamic-bracket-proto-write'
  | 'no-constructor-prototype-write'
  | 'no-unsafe-dangerously-set-innerhtml'
  | 'no-unsafe-iframe-srcdoc'

export interface Pass18SourceInvariantRule {
  readonly id: Pass18SourceInvariantRuleId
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

function defPass18Rule(
  id: Pass18SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  allowStringStart = false,
): Pass18SourceInvariantRule {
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

export const PASS18_SOURCE_INVARIANT_RULES: readonly Pass18SourceInvariantRule[] =
  [
    defPass18Rule(
      'no-hardcoded-aws-access-key',
      'security',
      /['"](?:AKIA|ASIA)[0-9A-Z]{16}['"]/u,
      'Do not hardcode AWS access keys (`AKIA*`/`ASIA*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass18Rule(
      'no-hardcoded-github-token',
      'security',
      /['"](?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}['"]/u,
      'Do not hardcode GitHub access tokens (`ghp_*`/`gho_*`/`ghs_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass18Rule(
      'no-hardcoded-npm-token',
      'security',
      /['"]npm_[A-Za-z0-9]{20,}['"]/u,
      'Do not hardcode npm registry tokens (`npm_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass18Rule(
      'no-hardcoded-slack-token',
      'security',
      /['"]xox[baprs]-[0-9A-Za-z-]{15,}['"]/u,
      'Do not hardcode Slack API tokens (`xox*-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass18Rule(
      'no-hardcoded-stripe-live-key',
      'security',
      /['"]sk_live_[0-9A-Za-z]{16,}['"]/u,
      'Do not hardcode Stripe live secret keys (`sk_live_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass18Rule(
      'no-aws-imds-metadata-ip',
      'security',
      /['"]https?:\/\/169\.254\.169\.254\b/u,
      'Avoid hardcoded cloud metadata IP `169.254.169.254` (SSRF exposure risk).',
      'code-with-strings',
      true,
    ),
    defPass18Rule(
      'no-hardcoded-0000-bind-host',
      'security',
      /\bhost\s*:\s*['"]0\.0\.0\.0['"]/u,
      "Avoid binding local services to all interfaces (`host: '0.0.0.0'`); bind to `'127.0.0.1'`.",
      'code-with-strings',
    ),
    defPass18Rule(
      'no-child-process-exec-interpolated',
      'security',
      /\bexec(?:Sync)?\s*\(\s*`[^`\n]*\$\{/u,
      'Avoid shell-interpolated `exec`/`execSync` template strings (command injection risk); use `execFileSync` with an args array.',
      'code-with-strings',
    ),
    defPass18Rule(
      'no-npm-registry-http-cleartext',
      'security',
      /['"]http:\/\/registry\.npmjs\.org\b/u,
      'Always use `https://registry.npmjs.org` instead of cleartext `http://`.',
      'code-with-strings',
      true,
    ),
    defPass18Rule(
      'no-git-insecure-ssl-verify-false',
      'security',
      /GIT_SSL_NO_VERIFY/u,
      'Do not disable Git TLS verification via `GIT_SSL_NO_VERIFY`.',
      'code-with-strings',
      true,
    ),
    defPass18Rule(
      'no-curl-insecure-flag',
      'security',
      /['"]--insecure['"]|curl\s+[^'"`\n]*\s-k\b/u,
      'Do not disable TLS certificate verification with `curl --insecure` / `-k`.',
      'code-with-strings',
      true,
    ),
    defPass18Rule(
      'no-wget-no-check-certificate',
      'security',
      /--no-check-certificate\b/u,
      'Do not disable TLS verification with `--no-check-certificate`.',
      'code-with-strings',
      true,
    ),
    defPass18Rule(
      'no-chmod-world-writable-777',
      'security',
      /(?:chmod(?:Sync)?\s*\([^,\n]+,|\bmode\s*:)\s*0o?777\b/u,
      'Avoid world-writable `0o777` permissions; use least-privilege `0o600`, `0o644`, or `0o755`.',
    ),
    defPass18Rule(
      'no-crypto-weak-hash-uppercase',
      'security',
      /\bcreate(?:Hash|Hmac)\s*\(\s*['"](?:MD5|SHA1|SHA-1|MD4|RIPEMD160)['"]/u,
      'Avoid weak `MD5`/`SHA1`/`SHA-1`/`MD4`/`RIPEMD160` hash or HMAC algorithms; use `sha256` or `sha512`.',
      'code-with-strings',
    ),
    defPass18Rule(
      'no-crypto-weak-dh-group',
      'security',
      /\bgetDiffieHellman\s*\(\s*['"]modp(?:1|2|5)['"]\s*\)/u,
      'Avoid weak Diffie-Hellman groups (`modp1`/`modp2`/`modp5`); use `modp14`+ or X25519.',
      'code-with-strings',
    ),
    defPass18Rule(
      'no-object-assign-prototype-target',
      'security',
      /\bObject\.assign\s*\(\s*[A-Za-z_$][\w$]*\.prototype\s*,/u,
      'Avoid mutating class/built-in prototypes via `Object.assign(Foo.prototype, ...)`.',
    ),
    defPass18Rule(
      'no-dynamic-bracket-proto-write',
      'security',
      /\[\s*['"]__proto__['"]\s*\]\s*=/u,
      "Avoid writing to `obj['__proto__']` (prototype pollution and V8 deopt).",
      'code-with-strings',
    ),
    defPass18Rule(
      'no-constructor-prototype-write',
      'security',
      /\.constructor\.prototype\b/u,
      'Avoid accessing `.constructor.prototype` (prototype-pollution gadget chain).',
    ),
    defPass18Rule(
      'no-unsafe-dangerously-set-innerhtml',
      'security',
      /\bdangerouslySetInnerHTML\b/u,
      'Avoid `dangerouslySetInnerHTML` XSS sinks; render escaped text or structured elements.',
    ),
    defPass18Rule(
      'no-unsafe-iframe-srcdoc',
      'security',
      /\.srcdoc\s*=(?!=)/u,
      'Avoid raw HTML injection via `iframe.srcdoc = ...`.',
    ),
  ] as const

export const PASS18_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass18SourceInvariantRuleId, string>
> = Object.freeze({
  'no-hardcoded-aws-access-key':
    'Blocks hardcoded AWS access keys from entering committed source',
  'no-hardcoded-github-token':
    'Blocks hardcoded GitHub tokens from entering committed source',
  'no-hardcoded-npm-token':
    'Blocks hardcoded npm tokens from entering committed source',
  'no-hardcoded-slack-token':
    'Blocks hardcoded Slack tokens from entering committed source',
  'no-hardcoded-stripe-live-key':
    'Blocks hardcoded Stripe live secret keys from entering committed source',
  'no-aws-imds-metadata-ip':
    'Blocks hardcoded cloud IMDS `169.254.169.254` SSRF targets',
  'no-hardcoded-0000-bind-host':
    "Prevents accidental all-interface `0.0.0.0` exposure in favor of `'127.0.0.1'`",
  'no-child-process-exec-interpolated':
    'Blocks command injection via interpolated `exec`/`execSync` template strings',
  'no-npm-registry-http-cleartext': 'Enforces HTTPS for npm registry URLs',
  'no-git-insecure-ssl-verify-false':
    'Prevents disabling Git TLS verification via `GIT_SSL_NO_VERIFY`',
  'no-curl-insecure-flag':
    'Prevents disabling TLS verification with `curl --insecure` / `-k`',
  'no-wget-no-check-certificate':
    'Prevents disabling TLS verification with `--no-check-certificate`',
  'no-chmod-world-writable-777':
    'Prevents world-writable `0o777` file and directory permissions',
  'no-crypto-weak-hash-uppercase':
    'Blocks uppercase weak `MD5`/`SHA1`/`MD4`/`RIPEMD160` crypto digests',
  'no-crypto-weak-dh-group':
    'Blocks weak 768–1536 bit Diffie-Hellman groups (`modp1`/`modp2`/`modp5`)',
  'no-object-assign-prototype-target':
    'Prevents runtime prototype mutation via `Object.assign(Foo.prototype, ...)`',
  'no-dynamic-bracket-proto-write':
    "Blocks prototype pollution writes via `obj['__proto__'] = ...`",
  'no-constructor-prototype-write':
    'Blocks `.constructor.prototype` prototype-pollution gadget chains',
  'no-unsafe-dangerously-set-innerhtml':
    'Blocks `dangerouslySetInnerHTML` XSS injection sinks',
  'no-unsafe-iframe-srcdoc':
    'Blocks raw HTML injection via `iframe.srcdoc` assignments',
})
