/**
 * @file Pass 38 (Loops 741–760) authored-source Code-is-Law invariants:
 *   AI/cloud/SaaS/infra secret token bans (xAI, Groq, Replicate, Perplexity,
 *   Doppler, Notion, CircleCI, Grafana Cloud, Supabase PAT, Netlify, Render,
 *   Neon, Square, Facebook, Tailscale, Figma) plus HSTS, TLS, WebSocket, and
 *   JWT expiration guards.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass38SourceInvariantRuleId =
  | 'no-hardcoded-xai-api-key'
  | 'no-hardcoded-groq-api-key'
  | 'no-hardcoded-replicate-token'
  | 'no-hardcoded-perplexity-api-key'
  | 'no-hardcoded-doppler-token'
  | 'no-hardcoded-notion-token'
  | 'no-hardcoded-circleci-pat'
  | 'no-hardcoded-grafana-cloud-token'
  | 'no-hardcoded-supabase-pat'
  | 'no-hardcoded-netlify-token'
  | 'no-hardcoded-render-api-key'
  | 'no-hardcoded-neon-api-key'
  | 'no-hardcoded-square-secret'
  | 'no-hardcoded-facebook-access-token'
  | 'no-hardcoded-tailscale-auth-key'
  | 'no-hardcoded-figma-pat'
  | 'no-hsts-max-age-zero'
  | 'no-tls-reject-unauthorized-zero'
  | 'no-plaintext-ws-remote-url'
  | 'no-jwt-verify-disabled'

export interface Pass38SourceInvariantRule {
  readonly id: Pass38SourceInvariantRuleId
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

function defPass38Rule(
  id: Pass38SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  allowStringStart = false,
): Pass38SourceInvariantRule {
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

export const PASS38_SOURCE_INVARIANT_RULES: readonly Pass38SourceInvariantRule[] =
  [
    defPass38Rule(
      'no-hardcoded-xai-api-key',
      'security',
      /['"]xai-[A-Za-z0-9]{24,}['"]/u,
      'Do not hardcode xAI API keys (`xai-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass38Rule(
      'no-hardcoded-groq-api-key',
      'security',
      /['"]gsk_[A-Za-z0-9]{24,}['"]/u,
      'Do not hardcode Groq API keys (`gsk_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass38Rule(
      'no-hardcoded-replicate-token',
      'security',
      /['"]r8_[A-Za-z0-9]{24,}['"]/u,
      'Do not hardcode Replicate API tokens (`r8_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass38Rule(
      'no-hardcoded-perplexity-api-key',
      'security',
      /['"]pplx-[0-9a-f]{32,}['"]/u,
      'Do not hardcode Perplexity API keys (`pplx-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass38Rule(
      'no-hardcoded-doppler-token',
      'security',
      /['"]dp\.(?:st|pt|sa|scim)\.[A-Za-z0-9_-]{24,}['"]/u,
      'Do not hardcode Doppler service/personal tokens (`dp.*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass38Rule(
      'no-hardcoded-notion-token',
      'security',
      /['"]ntn_[0-9A-Za-z]{30,}['"]/u,
      'Do not hardcode Notion integration tokens (`ntn_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass38Rule(
      'no-hardcoded-circleci-pat',
      'security',
      /['"]CCIPAT_[A-Za-z0-9_]{24,}['"]/u,
      'Do not hardcode CircleCI personal access tokens (`CCIPAT_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass38Rule(
      'no-hardcoded-grafana-cloud-token',
      'security',
      /['"]glc_[A-Za-z0-9_=+-]{24,}['"]/u,
      'Do not hardcode Grafana Cloud tokens (`glc_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass38Rule(
      'no-hardcoded-supabase-pat',
      'security',
      /['"]sbp_[0-9a-f]{32,}['"]/u,
      'Do not hardcode Supabase personal access tokens (`sbp_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass38Rule(
      'no-hardcoded-netlify-token',
      'security',
      /['"]nfp_[A-Za-z0-9]{30,}['"]/u,
      'Do not hardcode Netlify personal access tokens (`nfp_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass38Rule(
      'no-hardcoded-render-api-key',
      'security',
      /['"]rnd_[A-Za-z0-9]{24,}['"]/u,
      'Do not hardcode Render API keys (`rnd_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass38Rule(
      'no-hardcoded-neon-api-key',
      'security',
      /['"]napi_[A-Za-z0-9]{30,}['"]/u,
      'Do not hardcode Neon database API keys (`napi_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass38Rule(
      'no-hardcoded-square-secret',
      'security',
      /['"]sq0(?:atp|csp)-[A-Za-z0-9_-]{22,}['"]/u,
      'Do not hardcode Square OAuth/access secrets (`sq0*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass38Rule(
      'no-hardcoded-facebook-access-token',
      'security',
      /['"]EAA[0-9A-Za-z]{40,}['"]/u,
      'Do not hardcode Meta/Facebook access tokens (`EAA*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass38Rule(
      'no-hardcoded-tailscale-auth-key',
      'security',
      /['"]tskey-(?:auth|api|client)-[A-Za-z0-9_-]{24,}['"]/u,
      'Do not hardcode Tailscale auth/API keys (`tskey-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass38Rule(
      'no-hardcoded-figma-pat',
      'security',
      /['"]figd_[A-Za-z0-9_-]{32,}['"]/u,
      'Do not hardcode Figma personal access tokens (`figd_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass38Rule(
      'no-hsts-max-age-zero',
      'security',
      /Strict-Transport-Security['"]\s*[,:]\s*['"]max-age=0\b/iu,
      'Do not disable HSTS with `Strict-Transport-Security: max-age=0`.',
      'code-with-strings',
      true,
    ),
    defPass38Rule(
      'no-tls-reject-unauthorized-zero',
      'security',
      /\brejectUnauthorized\s*:\s*0\b/u,
      'Do not disable TLS certificate verification with `rejectUnauthorized: 0`.',
    ),
    defPass38Rule(
      'no-plaintext-ws-remote-url',
      'security',
      /['"]ws:\/\/(?!localhost\b|127\.0\.0\.1\b|\[::1\])[A-Za-z0-9.-]+/u,
      'Use encrypted `wss://` instead of plaintext `ws://` for remote WebSocket URLs.',
      'code-with-strings',
      true,
    ),
    defPass38Rule(
      'no-jwt-verify-disabled',
      'security',
      /\bignoreExpiration\s*:\s*true\b/u,
      'Do not bypass JWT token expiry checks with `ignoreExpiration: true`.',
    ),
  ] as const

export const PASS38_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass38SourceInvariantRuleId, string>
> = Object.freeze({
  'no-hardcoded-xai-api-key':
    'Blocks hardcoded xAI API keys from entering source',
  'no-hardcoded-groq-api-key':
    'Blocks hardcoded Groq API keys from entering source',
  'no-hardcoded-replicate-token':
    'Blocks hardcoded Replicate API tokens from entering source',
  'no-hardcoded-perplexity-api-key':
    'Blocks hardcoded Perplexity API keys from entering source',
  'no-hardcoded-doppler-token':
    'Blocks hardcoded Doppler tokens from entering source',
  'no-hardcoded-notion-token':
    'Blocks hardcoded Notion tokens from entering source',
  'no-hardcoded-circleci-pat':
    'Blocks hardcoded CircleCI PATs from entering source',
  'no-hardcoded-grafana-cloud-token':
    'Blocks hardcoded Grafana Cloud tokens from entering source',
  'no-hardcoded-supabase-pat':
    'Blocks hardcoded Supabase PATs from entering source',
  'no-hardcoded-netlify-token':
    'Blocks hardcoded Netlify tokens from entering source',
  'no-hardcoded-render-api-key':
    'Blocks hardcoded Render API keys from entering source',
  'no-hardcoded-neon-api-key':
    'Blocks hardcoded Neon API keys from entering source',
  'no-hardcoded-square-secret':
    'Blocks hardcoded Square secrets from entering source',
  'no-hardcoded-facebook-access-token':
    'Blocks hardcoded Meta/Facebook access tokens from entering source',
  'no-hardcoded-tailscale-auth-key':
    'Blocks hardcoded Tailscale keys from entering source',
  'no-hardcoded-figma-pat': 'Blocks hardcoded Figma PATs from entering source',
  'no-hsts-max-age-zero':
    'Prevents disabling HTTPS enforcement via `Strict-Transport-Security: max-age=0`',
  'no-tls-reject-unauthorized-zero':
    'Prevents disabling TLS verification via numeric `rejectUnauthorized: 0`',
  'no-plaintext-ws-remote-url':
    'Requires encrypted `wss://` for remote WebSocket connections',
  'no-jwt-verify-disabled':
    'Prevents accepting expired JWTs via `ignoreExpiration: true`',
})
