/**
 * @file Pass 23 (Loops 441–460) authored-source Code-is-Law invariants:
 *   AI/cloud/registry API key & DSN secret bans, HKDF/PBKDF2/randomInt/TLS
 *   cryptographic hygiene, CSP/cookie/DOM injection defenses, and SSH/Docker
 *   privilege guards.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass23SourceInvariantRuleId =
  | 'no-hardcoded-openai-api-key'
  | 'no-hardcoded-anthropic-api-key'
  | 'no-hardcoded-google-api-key'
  | 'no-hardcoded-gitlab-token'
  | 'no-hardcoded-pypi-token'
  | 'no-hardcoded-huggingface-token'
  | 'no-hardcoded-basic-auth-header'
  | 'no-hardcoded-db-dsn-password'
  | 'no-crypto-weak-hkdf-digest'
  | 'no-crypto-static-salt-literal'
  | 'no-crypto-randomint-equal-bounds'
  | 'no-crypto-randomint-zero-max'
  | 'no-tls-secure-protocol-legacy'
  | 'no-csp-unsafe-eval-directive'
  | 'no-cookie-samesite-none-insecure'
  | 'no-dom-insert-adjacent-html'
  | 'no-dom-range-contextual-fragment'
  | 'no-location-href-javascript'
  | 'no-ssh-strict-host-key-checking-no'
  | 'no-docker-privileged-flag'

export interface Pass23SourceInvariantRule {
  readonly id: Pass23SourceInvariantRuleId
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

function defPass23Rule(
  id: Pass23SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  allowStringStart = false,
  fileFilter?: (relPath: string) => boolean,
): Pass23SourceInvariantRule {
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
    fileFilter,
  }
}

export const PASS23_SOURCE_INVARIANT_RULES: readonly Pass23SourceInvariantRule[] =
  [
    defPass23Rule(
      'no-hardcoded-openai-api-key',
      'security',
      /['"]sk-(?:proj-)?[A-Za-z0-9]{20,}['"]/u,
      'Do not hardcode OpenAI API keys (`sk-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass23Rule(
      'no-hardcoded-anthropic-api-key',
      'security',
      /['"]sk-ant-[A-Za-z0-9_-]{20,}['"]/u,
      'Do not hardcode Anthropic API keys (`sk-ant-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass23Rule(
      'no-hardcoded-google-api-key',
      'security',
      /['"]AIza[0-9A-Za-z_-]{30,}['"]/u,
      'Do not hardcode Google API keys (`AIza*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass23Rule(
      'no-hardcoded-gitlab-token',
      'security',
      /['"]glpat-[A-Za-z0-9_-]{18,}['"]/u,
      'Do not hardcode GitLab personal access tokens (`glpat-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass23Rule(
      'no-hardcoded-pypi-token',
      'security',
      /['"]pypi-[A-Za-z0-9_-]{20,}['"]/u,
      'Do not hardcode PyPI API tokens (`pypi-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass23Rule(
      'no-hardcoded-huggingface-token',
      'security',
      /['"]hf_[A-Za-z0-9]{20,}['"]/u,
      'Do not hardcode Hugging Face tokens (`hf_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass23Rule(
      'no-hardcoded-basic-auth-header',
      'security',
      /['"]Basic\s+[A-Za-z0-9+/]{12,}={0,2}['"]/u,
      'Do not hardcode HTTP `Basic` Authorization credentials in committed source.',
      'code-with-strings',
      true,
    ),
    defPass23Rule(
      'no-hardcoded-db-dsn-password',
      'security',
      /['"](?:postgres|postgresql|mysql|mongodb(?:\+srv)?|redis):\/\/[^/\s'"@]+:[^/\s'"@]+@/u,
      'Do not embed database passwords directly in connection DSN strings.',
      'code-with-strings',
      true,
    ),
    defPass23Rule(
      'no-crypto-weak-hkdf-digest',
      'security',
      /\bhkdf(?:Sync)?\s*\(\s*['"](?:md5|sha1)['"]/iu,
      'Avoid weak `md5`/`sha1` HKDF digests; use `sha256` or `sha512`.',
      'code-with-strings',
    ),
    defPass23Rule(
      'no-crypto-static-salt-literal',
      'security',
      /\b(?:pbkdf2|scrypt)(?:Sync)?\s*\([^,\n]+,\s*['"](?:salt|static|1234|password|test)['"]/iu,
      'Never use a hardcoded placeholder salt in `pbkdf2`/`scrypt`; generate a unique `randomBytes(16)` salt.',
      'code-with-strings',
    ),
    defPass23Rule(
      'no-crypto-randomint-equal-bounds',
      'error-hygiene',
      /\brandomInt\s*\(\s*(\d+)\s*,\s*\1\s*\)/u,
      '`randomInt(n, n)` with equal min and max throws `RangeError` at runtime.',
    ),
    defPass23Rule(
      'no-crypto-randomint-zero-max',
      'error-hygiene',
      /\brandomInt\s*\(\s*0\s*\)/u,
      '`randomInt(0)` throws `RangeError` (`max` must be `>= 1`).',
    ),
    defPass23Rule(
      'no-tls-secure-protocol-legacy',
      'security',
      /\bsecureProtocol\s*:\s*['"](?:SSLv2|SSLv3|TLSv1)(?:_method|_client_method|_server_method)?['"]/u,
      'Avoid legacy `secureProtocol` SSLv2/SSLv3/TLSv1 methods; use `minVersion: "TLSv1.3"`.',
      'code-with-strings',
    ),
    defPass23Rule(
      'no-csp-unsafe-eval-directive',
      'security',
      /["'][^"\n]*'unsafe-eval'[^"\n]*["']/u,
      "Avoid `'unsafe-eval'` in Content-Security-Policy headers.",
      'code-with-strings',
      true,
      isNotCodeIsLawRuleFile,
    ),
    defPass23Rule(
      'no-cookie-samesite-none-insecure',
      'security',
      /SameSite=None(?![^'"\n]*Secure)/u,
      'Cookies with `SameSite=None` must also set the `Secure` attribute.',
      'code-with-strings',
      true,
    ),
    defPass23Rule(
      'no-dom-insert-adjacent-html',
      'security',
      /\.insertAdjacentHTML\s*\(/u,
      'Avoid `.insertAdjacentHTML()` DOM XSS sinks; construct DOM nodes safely.',
    ),
    defPass23Rule(
      'no-dom-range-contextual-fragment',
      'security',
      /\.createContextualFragment\s*\(/u,
      'Avoid `Range.createContextualFragment()` raw HTML parsing sinks.',
    ),
    defPass23Rule(
      'no-location-href-javascript',
      'security',
      /\blocation\.(?:href|assign|replace)\s*(?:=|\()\s*['"]javascript:/iu,
      'Avoid `javascript:` navigation via `location.href`/`assign`/`replace`.',
      'code-with-strings',
    ),
    defPass23Rule(
      'no-ssh-strict-host-key-checking-no',
      'security',
      /StrictHostKeyChecking=no\b/u,
      'Do not disable SSH host-key verification with `StrictHostKeyChecking=no`.',
      'code-with-strings',
      true,
      isNotCodeIsLawRuleFile,
    ),
    defPass23Rule(
      'no-docker-privileged-flag',
      'security',
      /['"]--privileged['"]/u,
      'Avoid `--privileged` container escalation flags in committed source.',
      'code-with-strings',
      true,
      isNotCodeIsLawRuleFile,
    ),
  ] as const

export const PASS23_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass23SourceInvariantRuleId, string>
> = Object.freeze({
  'no-hardcoded-openai-api-key':
    'Blocks hardcoded OpenAI API keys from entering source',
  'no-hardcoded-anthropic-api-key':
    'Blocks hardcoded Anthropic API keys from entering source',
  'no-hardcoded-google-api-key':
    'Blocks hardcoded Google API keys from entering source',
  'no-hardcoded-gitlab-token':
    'Blocks hardcoded GitLab personal access tokens from entering source',
  'no-hardcoded-pypi-token':
    'Blocks hardcoded PyPI tokens from entering source',
  'no-hardcoded-huggingface-token':
    'Blocks hardcoded Hugging Face tokens from entering source',
  'no-hardcoded-basic-auth-header':
    'Blocks hardcoded HTTP Basic Authorization credentials in source',
  'no-hardcoded-db-dsn-password':
    'Blocks embedded passwords in database connection DSN strings',
  'no-crypto-weak-hkdf-digest':
    'Enforces SHA-256+ digests in HKDF key derivation',
  'no-crypto-static-salt-literal':
    'Prevents weak placeholder salts in `pbkdf2`/`scrypt` calls',
  'no-crypto-randomint-equal-bounds':
    'Prevents runtime `RangeError` from `randomInt(n, n)`',
  'no-crypto-randomint-zero-max':
    'Prevents runtime `RangeError` from `randomInt(0)`',
  'no-tls-secure-protocol-legacy':
    'Blocks obsolete `secureProtocol` SSL/TLSv1 method strings',
  'no-csp-unsafe-eval-directive':
    "Blocks `'unsafe-eval'` in Content-Security-Policy definitions",
  'no-cookie-samesite-none-insecure':
    'Requires `Secure` whenever `SameSite=None` is configured on cookies',
  'no-dom-insert-adjacent-html':
    'Blocks `.insertAdjacentHTML()` DOM XSS injection sinks',
  'no-dom-range-contextual-fragment':
    'Blocks `createContextualFragment()` raw HTML parsing sinks',
  'no-location-href-javascript':
    'Blocks `javascript:` URI navigation on `location`',
  'no-ssh-strict-host-key-checking-no':
    'Prevents MITM exposure from `StrictHostKeyChecking=no`',
  'no-docker-privileged-flag':
    'Prevents container breakout exposure from `--privileged` flags',
})
