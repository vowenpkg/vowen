/**
 * @file Pass 28 (Loops 541–560) authored-source Code-is-Law invariants:
 *   cloud/SaaS/webhook credential secret bans, JWT `alg: none` guard,
 *   cryptographic verify/PBKDF2/randomFill hygiene, CSP/cookie/header defenses,
 *   and npm TLS strict-ssl enforcement.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass28SourceInvariantRuleId =
  | 'no-hardcoded-stripe-restricted-key'
  | 'no-hardcoded-sendgrid-api-key'
  | 'no-hardcoded-twilio-api-key'
  | 'no-hardcoded-mailgun-api-key'
  | 'no-hardcoded-discord-webhook-url'
  | 'no-hardcoded-slack-webhook-url'
  | 'no-hardcoded-github-fine-grained-pat'
  | 'no-hardcoded-linear-api-key'
  | 'no-hardcoded-vercel-token'
  | 'no-hardcoded-supabase-secret-key'
  | 'no-hardcoded-digitalocean-token'
  | 'no-hardcoded-databricks-token'
  | 'no-jwt-alg-none'
  | 'no-crypto-weak-verify-digest'
  | 'no-crypto-random-fill-zero'
  | 'no-crypto-pbkdf2-zero-keylen'
  | 'no-csp-unsafe-inline-script'
  | 'no-cookie-httponly-false'
  | 'no-x-powered-by-header-set'
  | 'no-npm-strict-ssl-false'

export interface Pass28SourceInvariantRule {
  readonly id: Pass28SourceInvariantRuleId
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

function defPass28Rule(
  id: Pass28SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  allowStringStart = false,
  fileFilter?: (relPath: string) => boolean,
): Pass28SourceInvariantRule {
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

export const PASS28_SOURCE_INVARIANT_RULES: readonly Pass28SourceInvariantRule[] =
  [
    defPass28Rule(
      'no-hardcoded-stripe-restricted-key',
      'security',
      /['"]rk_live_[0-9A-Za-z]{16,}['"]/u,
      'Do not hardcode Stripe restricted live keys (`rk_live_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass28Rule(
      'no-hardcoded-sendgrid-api-key',
      'security',
      /['"]SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{20,}['"]/u,
      'Do not hardcode SendGrid API keys (`SG.*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass28Rule(
      'no-hardcoded-twilio-api-key',
      'security',
      /['"]SK[0-9a-f]{32}['"]/u,
      'Do not hardcode Twilio API keys (`SK*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass28Rule(
      'no-hardcoded-mailgun-api-key',
      'security',
      /['"]key-[0-9a-f]{32}['"]/u,
      'Do not hardcode Mailgun API keys (`key-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass28Rule(
      'no-hardcoded-discord-webhook-url',
      'security',
      /['"]https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+['"]/u,
      'Do not hardcode Discord webhook secret URLs in committed source.',
      'code-with-strings',
      true,
    ),
    defPass28Rule(
      'no-hardcoded-slack-webhook-url',
      'security',
      /['"]https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]+['"]/u,
      'Do not hardcode Slack incoming webhook URLs in committed source.',
      'code-with-strings',
      true,
    ),
    defPass28Rule(
      'no-hardcoded-github-fine-grained-pat',
      'security',
      /['"]github_pat_[A-Za-z0-9_]{30,}['"]/u,
      'Do not hardcode GitHub fine-grained personal access tokens (`github_pat_*`) in source.',
      'code-with-strings',
      true,
    ),
    defPass28Rule(
      'no-hardcoded-linear-api-key',
      'security',
      /['"]lin_api_[A-Za-z0-9]{20,}['"]/u,
      'Do not hardcode Linear API keys (`lin_api_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass28Rule(
      'no-hardcoded-vercel-token',
      'security',
      /['"]vcp_[A-Za-z0-9]{20,}['"]/u,
      'Do not hardcode Vercel tokens (`vcp_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass28Rule(
      'no-hardcoded-supabase-secret-key',
      'security',
      /['"]sb_secret_[A-Za-z0-9_-]{20,}['"]/u,
      'Do not hardcode Supabase secret keys (`sb_secret_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass28Rule(
      'no-hardcoded-digitalocean-token',
      'security',
      /['"]do[por]_v1_[0-9a-f]{64}['"]/u,
      'Do not hardcode DigitalOcean API tokens (`do[por]_v1_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass28Rule(
      'no-hardcoded-databricks-token',
      'security',
      /['"]dapi[0-9a-f]{32}(?:-\d)?['"]/u,
      'Do not hardcode Databricks API tokens (`dapi*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass28Rule(
      'no-jwt-alg-none',
      'security',
      /\balg(?:orithm)?s?\s*:\s*(?:\[\s*)?['"]none['"]/iu,
      "Never accept or sign JWTs with `alg: 'none'` (disables signature verification).",
      'code-with-strings',
      false,
      isNotCodeIsLawRuleFile,
    ),
    defPass28Rule(
      'no-crypto-weak-verify-digest',
      'security',
      /\bcreateVerify\s*\(\s*['"](?:md5|sha1|RSA-MD5|RSA-SHA1)['"]\s*\)/iu,
      'Avoid weak `md5`/`sha1` signature verification digests; use `RSA-SHA256` or stronger.',
      'code-with-strings',
    ),
    defPass28Rule(
      'no-crypto-random-fill-zero',
      'error-hygiene',
      /\brandomFill(?:Sync)?\s*\([^,\n]+,\s*0\s*,\s*0\s*\)/u,
      '`randomFill(buf, 0, 0)` fills zero bytes and leaves the buffer uninitialized.',
    ),
    defPass28Rule(
      'no-crypto-pbkdf2-zero-keylen',
      'security',
      /\bpbkdf2(?:Sync)?\s*\([^,\n]+,[^,\n]+,[^,\n]+,\s*0\s*,/u,
      '`pbkdf2` with `keylen = 0` derives an empty key; derive at least 32 bytes.',
      'code-with-strings',
    ),
    defPass28Rule(
      'no-csp-unsafe-inline-script',
      'security',
      /script-src[^"'\n]*'unsafe-inline'/u,
      "Avoid `'unsafe-inline'` in CSP `script-src` directives; use nonces or hashes.",
      'code-with-strings',
      true,
      isNotCodeIsLawRuleFile,
    ),
    defPass28Rule(
      'no-cookie-httponly-false',
      'security',
      /\bhttpOnly\s*:\s*false\b/u,
      'Do not explicitly disable `httpOnly` on cookies (exposes tokens to XSS).',
    ),
    defPass28Rule(
      'no-x-powered-by-header-set',
      'security',
      /\.setHeader\s*\(\s*['"]X-Powered-By['"]/iu,
      'Do not emit `X-Powered-By` headers that fingerprint server internals.',
      'code-with-strings',
    ),
    defPass28Rule(
      'no-npm-strict-ssl-false',
      'security',
      /strict-ssl=false\b|\bnpm_config_strict_ssl\s*=\s*['"]?false\b/u,
      'Never disable registry TLS verification with `strict-ssl=false`.',
      'code-with-strings',
      true,
      isNotCodeIsLawRuleFile,
    ),
  ] as const

export const PASS28_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass28SourceInvariantRuleId, string>
> = Object.freeze({
  'no-hardcoded-stripe-restricted-key':
    'Blocks hardcoded Stripe restricted live keys from entering source',
  'no-hardcoded-sendgrid-api-key':
    'Blocks hardcoded SendGrid API keys from entering source',
  'no-hardcoded-twilio-api-key':
    'Blocks hardcoded Twilio API keys from entering source',
  'no-hardcoded-mailgun-api-key':
    'Blocks hardcoded Mailgun API keys from entering source',
  'no-hardcoded-discord-webhook-url':
    'Blocks hardcoded Discord webhook URLs from entering source',
  'no-hardcoded-slack-webhook-url':
    'Blocks hardcoded Slack webhook URLs from entering source',
  'no-hardcoded-github-fine-grained-pat':
    'Blocks hardcoded GitHub fine-grained PATs from entering source',
  'no-hardcoded-linear-api-key':
    'Blocks hardcoded Linear API keys from entering source',
  'no-hardcoded-vercel-token':
    'Blocks hardcoded Vercel tokens from entering source',
  'no-hardcoded-supabase-secret-key':
    'Blocks hardcoded Supabase secret keys from entering source',
  'no-hardcoded-digitalocean-token':
    'Blocks hardcoded DigitalOcean API tokens from entering source',
  'no-hardcoded-databricks-token':
    'Blocks hardcoded Databricks API tokens from entering source',
  'no-jwt-alg-none': "Prevents JWT signature bypass via `alg: 'none'`",
  'no-crypto-weak-verify-digest':
    'Enforces SHA-256+ digests in `crypto.createVerify()`',
  'no-crypto-random-fill-zero':
    'Prevents zero-byte no-op `randomFill(buf, 0, 0)` calls',
  'no-crypto-pbkdf2-zero-keylen':
    'Prevents zero-length derived keys from `pbkdf2`',
  'no-csp-unsafe-inline-script':
    "Blocks `'unsafe-inline'` in CSP `script-src` policies",
  'no-cookie-httponly-false':
    'Prevents explicit `httpOnly: false` cookie XSS exposure',
  'no-x-powered-by-header-set':
    'Prevents server fingerprinting via `X-Powered-By` headers',
  'no-npm-strict-ssl-false':
    'Blocks disabling registry TLS verification via `strict-ssl=false`',
})
