/**
 * @file Pass 33 (Loops 641–660) authored-source Code-is-Law invariants:
 *   payment/SaaS/CI/registry/observability/encryption secret bans, WebCrypto
 *   SHA-1 ban, security header hardening, plaintext git credentials, and
 *   world-writable `0o666` permissions.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass33SourceInvariantRuleId =
  | 'no-hardcoded-stripe-webhook-secret'
  | 'no-hardcoded-shopify-access-token'
  | 'no-hardcoded-docker-pat'
  | 'no-hardcoded-vault-service-token'
  | 'no-hardcoded-planetscale-token'
  | 'no-hardcoded-sentry-auth-token'
  | 'no-hardcoded-grafana-service-token'
  | 'no-hardcoded-posthog-personal-key'
  | 'no-hardcoded-resend-api-key'
  | 'no-hardcoded-rubygems-api-key'
  | 'no-hardcoded-google-oauth-token'
  | 'no-hardcoded-slack-app-token'
  | 'no-hardcoded-age-secret-key'
  | 'no-hardcoded-cloudflare-r2-token'
  | 'no-hardcoded-pulumi-token'
  | 'no-webcrypto-weak-sha1-digest'
  | 'no-x-frame-options-allowall'
  | 'no-referrer-policy-unsafe-url'
  | 'no-git-credential-plaintext-store'
  | 'no-chmod-world-writable-666'

export interface Pass33SourceInvariantRule {
  readonly id: Pass33SourceInvariantRuleId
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

function defPass33Rule(
  id: Pass33SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  allowStringStart = false,
  fileFilter?: (relPath: string) => boolean,
): Pass33SourceInvariantRule {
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

export const PASS33_SOURCE_INVARIANT_RULES: readonly Pass33SourceInvariantRule[] =
  [
    defPass33Rule(
      'no-hardcoded-stripe-webhook-secret',
      'security',
      /['"]whsec_[A-Za-z0-9]{24,}['"]/u,
      'Do not hardcode Stripe webhook signing secrets (`whsec_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass33Rule(
      'no-hardcoded-shopify-access-token',
      'security',
      /['"]shp(?:at|ca|pa|ss)_[0-9a-f]{32}['"]/u,
      'Do not hardcode Shopify access tokens (`shp*_`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass33Rule(
      'no-hardcoded-docker-pat',
      'security',
      /['"]dckr_pat_[A-Za-z0-9_-]{24,}['"]/u,
      'Do not hardcode Docker Hub personal access tokens (`dckr_pat_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass33Rule(
      'no-hardcoded-vault-service-token',
      'security',
      /['"]hv[sb]\.[A-Za-z0-9_-]{20,}['"]/u,
      'Do not hardcode HashiCorp Vault tokens (`hvs.*`/`hvb.*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass33Rule(
      'no-hardcoded-planetscale-token',
      'security',
      /['"]pscale_(?:tkn|pw)_[A-Za-z0-9_-]{24,}['"]/u,
      'Do not hardcode PlanetScale tokens/passwords (`pscale_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass33Rule(
      'no-hardcoded-sentry-auth-token',
      'security',
      /['"]sntry[su]_[A-Za-z0-9_=-]{24,}['"]/u,
      'Do not hardcode Sentry auth tokens (`sntrys_*`/`sntryu_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass33Rule(
      'no-hardcoded-grafana-service-token',
      'security',
      /['"]glsa_[A-Za-z0-9_]{24,}['"]/u,
      'Do not hardcode Grafana service account tokens (`glsa_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass33Rule(
      'no-hardcoded-posthog-personal-key',
      'security',
      /['"]phx_[A-Za-z0-9]{24,}['"]/u,
      'Do not hardcode PostHog personal API keys (`phx_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass33Rule(
      'no-hardcoded-resend-api-key',
      'security',
      /['"]re_[A-Za-z0-9_]{24,}['"]/u,
      'Do not hardcode Resend API keys (`re_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass33Rule(
      'no-hardcoded-rubygems-api-key',
      'security',
      /['"]rubygems_[0-9a-f]{40,}['"]/u,
      'Do not hardcode RubyGems API keys (`rubygems_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass33Rule(
      'no-hardcoded-google-oauth-token',
      'security',
      /['"]ya29\.[A-Za-z0-9_-]{30,}['"]/u,
      'Do not hardcode Google OAuth2 access tokens (`ya29.*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass33Rule(
      'no-hardcoded-slack-app-token',
      'security',
      /['"]xapp-\d-[A-Z0-9]+-\d+-[0-9a-f]{32,}['"]/u,
      'Do not hardcode Slack app-level tokens (`xapp-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass33Rule(
      'no-hardcoded-age-secret-key',
      'security',
      /['"]AGE-SECRET-KEY-1[0-9A-Z]{40,}['"]/u,
      'Do not hardcode `age` private encryption keys (`AGE-SECRET-KEY-1*`) in source.',
      'code-with-strings',
      true,
    ),
    defPass33Rule(
      'no-hardcoded-cloudflare-r2-token',
      'security',
      /['"]cfut_[A-Za-z0-9_-]{24,}['"]/u,
      'Do not hardcode Cloudflare API tokens (`cfut_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass33Rule(
      'no-hardcoded-pulumi-token',
      'security',
      /['"]pul-[0-9a-f]{40}['"]/u,
      'Do not hardcode Pulumi access tokens (`pul-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass33Rule(
      'no-webcrypto-weak-sha1-digest',
      'security',
      /\.subtle\.digest\s*\(\s*['"]SHA-1['"]/iu,
      'Avoid weak `SHA-1` in `crypto.subtle.digest()`; use `SHA-256` or `SHA-512`.',
      'code-with-strings',
    ),
    defPass33Rule(
      'no-x-frame-options-allowall',
      'security',
      /['"]X-Frame-Options['"]\s*[,:]\s*['"]ALLOWALL['"]/iu,
      'Avoid `X-Frame-Options: ALLOWALL` (exposes pages to clickjacking); use `DENY` or `SAMEORIGIN`.',
      'code-with-strings',
      true,
    ),
    defPass33Rule(
      'no-referrer-policy-unsafe-url',
      'security',
      /['"]Referrer-Policy['"]\s*[,:]\s*['"]unsafe-url['"]/iu,
      'Avoid `Referrer-Policy: unsafe-url` (leaks full URLs across origins); use `strict-origin-when-cross-origin`.',
      'code-with-strings',
      true,
    ),
    defPass33Rule(
      'no-git-credential-plaintext-store',
      'security',
      /credential\.helper\s+store\b/u,
      'Avoid `credential.helper store` (writes Git credentials in plaintext to disk).',
      'code-with-strings',
      true,
      isNotCodeIsLawRuleFile,
    ),
    defPass33Rule(
      'no-chmod-world-writable-666',
      'security',
      /\b0o?666\b/u,
      'Avoid world-writable file permission `0o666`; use `0o600` or `0o644`.',
    ),
  ] as const

export const PASS33_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass33SourceInvariantRuleId, string>
> = Object.freeze({
  'no-hardcoded-stripe-webhook-secret':
    'Blocks hardcoded Stripe webhook signing secrets from entering source',
  'no-hardcoded-shopify-access-token':
    'Blocks hardcoded Shopify access tokens from entering source',
  'no-hardcoded-docker-pat':
    'Blocks hardcoded Docker Hub PATs from entering source',
  'no-hardcoded-vault-service-token':
    'Blocks hardcoded HashiCorp Vault tokens from entering source',
  'no-hardcoded-planetscale-token':
    'Blocks hardcoded PlanetScale tokens from entering source',
  'no-hardcoded-sentry-auth-token':
    'Blocks hardcoded Sentry auth tokens from entering source',
  'no-hardcoded-grafana-service-token':
    'Blocks hardcoded Grafana service tokens from entering source',
  'no-hardcoded-posthog-personal-key':
    'Blocks hardcoded PostHog personal keys from entering source',
  'no-hardcoded-resend-api-key':
    'Blocks hardcoded Resend API keys from entering source',
  'no-hardcoded-rubygems-api-key':
    'Blocks hardcoded RubyGems API keys from entering source',
  'no-hardcoded-google-oauth-token':
    'Blocks hardcoded Google OAuth2 tokens from entering source',
  'no-hardcoded-slack-app-token':
    'Blocks hardcoded Slack app-level tokens from entering source',
  'no-hardcoded-age-secret-key':
    'Blocks hardcoded `age` private keys from entering source',
  'no-hardcoded-cloudflare-r2-token':
    'Blocks hardcoded Cloudflare API tokens from entering source',
  'no-hardcoded-pulumi-token':
    'Blocks hardcoded Pulumi access tokens from entering source',
  'no-webcrypto-weak-sha1-digest':
    'Enforces SHA-256+ in `crypto.subtle.digest()` calls',
  'no-x-frame-options-allowall':
    'Prevents clickjacking via `X-Frame-Options: ALLOWALL`',
  'no-referrer-policy-unsafe-url':
    'Prevents cross-origin URL leakage via `Referrer-Policy: unsafe-url`',
  'no-git-credential-plaintext-store':
    'Prevents plaintext Git credential storage via `credential.helper store`',
  'no-chmod-world-writable-666':
    'Prevents world-writable `0o666` file permissions',
})
