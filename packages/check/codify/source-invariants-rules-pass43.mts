/**
 * @file Pass 43 (Loops 841–860) authored-source Code-is-Law invariants:
 *   AI/CI/APM/payment/cloud credential secret bans (OpenRouter, OpenAI
 *   svc-acct, LangSmith, Pinecone, Tavily, E2B, Cerebras, Fireworks, GitLab
 *   runner/deploy, New Relic, Dynatrace, Razorpay, Flutterwave, Buildkite,
 *   Cloudinary, Vault), embedded AMQP/FTP credentials, GCP metadata SSRF,
 *   plaintext LDAP, and null TLS verification.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass43SourceInvariantRuleId =
  | 'no-hardcoded-openrouter-api-key'
  | 'no-hardcoded-openai-svcacct-key'
  | 'no-hardcoded-langsmith-api-key'
  | 'no-hardcoded-pinecone-api-key'
  | 'no-hardcoded-tavily-api-key'
  | 'no-hardcoded-e2b-api-key'
  | 'no-hardcoded-cerebras-api-key'
  | 'no-hardcoded-fireworks-api-key'
  | 'no-hardcoded-gitlab-runner-token'
  | 'no-hardcoded-newrelic-api-key'
  | 'no-hardcoded-dynatrace-token'
  | 'no-hardcoded-razorpay-live-key'
  | 'no-hardcoded-flutterwave-live-key'
  | 'no-hardcoded-amqp-ftp-credentials'
  | 'no-gcp-metadata-http-endpoint'
  | 'no-hardcoded-buildkite-token'
  | 'no-tls-reject-unauthorized-null'
  | 'no-plaintext-ldap-url'
  | 'no-hardcoded-cloudinary-url'
  | 'no-hardcoded-vault-root-token'

export interface Pass43SourceInvariantRule {
  readonly id: Pass43SourceInvariantRuleId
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

function defPass43Rule(
  id: Pass43SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  allowStringStart = false,
): Pass43SourceInvariantRule {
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

export const PASS43_SOURCE_INVARIANT_RULES: readonly Pass43SourceInvariantRule[] =
  [
    defPass43Rule(
      'no-hardcoded-openrouter-api-key',
      'security',
      /['"]sk-or-v1-[0-9a-f]{40,}['"]/u,
      'Do not hardcode OpenRouter API keys (`sk-or-v1-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass43Rule(
      'no-hardcoded-openai-svcacct-key',
      'security',
      /['"]sk-svcacct-[A-Za-z0-9_-]{30,}['"]/u,
      'Do not hardcode OpenAI service-account keys (`sk-svcacct-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass43Rule(
      'no-hardcoded-langsmith-api-key',
      'security',
      /['"]lsv2_(?:pt|sk)_[0-9a-f]{32}_[0-9a-f]{10}['"]/u,
      'Do not hardcode LangSmith API keys (`lsv2_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass43Rule(
      'no-hardcoded-pinecone-api-key',
      'security',
      /['"]pcsk_[A-Za-z0-9_]{32,}['"]/u,
      'Do not hardcode Pinecone API keys (`pcsk_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass43Rule(
      'no-hardcoded-tavily-api-key',
      'security',
      /['"]tvly-(?:dev-|prod-)?[A-Za-z0-9]{24,}['"]/u,
      'Do not hardcode Tavily API keys (`tvly-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass43Rule(
      'no-hardcoded-e2b-api-key',
      'security',
      /['"]e2b_[0-9a-f]{32,}['"]/u,
      'Do not hardcode E2B API keys (`e2b_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass43Rule(
      'no-hardcoded-cerebras-api-key',
      'security',
      /['"]csk-[A-Za-z0-9]{32,}['"]/u,
      'Do not hardcode Cerebras API keys (`csk-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass43Rule(
      'no-hardcoded-fireworks-api-key',
      'security',
      /['"]fw_[A-Za-z0-9]{24,}['"]/u,
      'Do not hardcode Fireworks AI API keys (`fw_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass43Rule(
      'no-hardcoded-gitlab-runner-token',
      'security',
      /['"]gl(?:rt|dt|oas|cbt)-[A-Za-z0-9_-]{20,}['"]/u,
      'Do not hardcode GitLab runner/deploy/OAuth tokens (`glrt-*`/`gldt-*`/`gloas-*`) in source.',
      'code-with-strings',
      true,
    ),
    defPass43Rule(
      'no-hardcoded-newrelic-api-key',
      'security',
      /['"]NRAK-[A-Z0-9]{24,}['"]/u,
      'Do not hardcode New Relic API keys (`NRAK-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass43Rule(
      'no-hardcoded-dynatrace-token',
      'security',
      /['"]dt0c01\.[A-Z0-9]{24}\.[A-Z0-9]{40,}['"]/u,
      'Do not hardcode Dynatrace API tokens (`dt0c01.*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass43Rule(
      'no-hardcoded-razorpay-live-key',
      'security',
      /['"]rzp_live_[A-Za-z0-9]{14,}['"]/u,
      'Do not hardcode Razorpay live keys (`rzp_live_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass43Rule(
      'no-hardcoded-flutterwave-live-key',
      'security',
      /['"]FLWSECK-[0-9a-f]{32}-X['"]/u,
      'Do not hardcode Flutterwave live secret keys (`FLWSECK-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass43Rule(
      'no-hardcoded-amqp-ftp-credentials',
      'security',
      /['"](?:amqps?|ftp|sftp):\/\/[^/\s'"@]+:[^/\s'"@]+@/u,
      'Do not embed passwords directly in AMQP/FTP/SFTP connection URLs.',
      'code-with-strings',
      true,
    ),
    defPass43Rule(
      'no-gcp-metadata-http-endpoint',
      'security',
      /['"]http:\/\/metadata\.google\.internal\b/u,
      'Avoid hardcoding GCP instance metadata endpoint `http://metadata.google.internal` in source.',
      'code-with-strings',
      true,
    ),
    defPass43Rule(
      'no-hardcoded-buildkite-token',
      'security',
      /['"]bkua_[0-9a-f]{40}['"]/u,
      'Do not hardcode Buildkite API tokens (`bkua_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass43Rule(
      'no-tls-reject-unauthorized-null',
      'security',
      /\brejectUnauthorized\s*:\s*null\b/u,
      'Do not pass `rejectUnauthorized: null` in TLS options; keep certificate verification enabled.',
    ),
    defPass43Rule(
      'no-plaintext-ldap-url',
      'security',
      /['"]ldap:\/\/(?!localhost\b|127\.0\.0\.1\b)[A-Za-z0-9.-]+/u,
      'Use encrypted `ldaps://` instead of plaintext `ldap://` for remote directory servers.',
      'code-with-strings',
      true,
    ),
    defPass43Rule(
      'no-hardcoded-cloudinary-url',
      'security',
      /['"]cloudinary:\/\/\d+:[A-Za-z0-9_-]{16,}@[A-Za-z0-9_-]+['"]/u,
      'Do not hardcode Cloudinary credential URLs (`cloudinary://...`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass43Rule(
      'no-hardcoded-vault-root-token',
      'security',
      /['"]s\.[A-Za-z0-9]{24}['"]/u,
      'Do not hardcode legacy HashiCorp Vault tokens (`s.*`) in committed source.',
      'code-with-strings',
      true,
    ),
  ] as const

export const PASS43_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass43SourceInvariantRuleId, string>
> = Object.freeze({
  'no-hardcoded-openrouter-api-key':
    'Blocks hardcoded OpenRouter API keys from entering source',
  'no-hardcoded-openai-svcacct-key':
    'Blocks hardcoded OpenAI service-account keys from entering source',
  'no-hardcoded-langsmith-api-key':
    'Blocks hardcoded LangSmith API keys from entering source',
  'no-hardcoded-pinecone-api-key':
    'Blocks hardcoded Pinecone API keys from entering source',
  'no-hardcoded-tavily-api-key':
    'Blocks hardcoded Tavily API keys from entering source',
  'no-hardcoded-e2b-api-key':
    'Blocks hardcoded E2B API keys from entering source',
  'no-hardcoded-cerebras-api-key':
    'Blocks hardcoded Cerebras API keys from entering source',
  'no-hardcoded-fireworks-api-key':
    'Blocks hardcoded Fireworks AI API keys from entering source',
  'no-hardcoded-gitlab-runner-token':
    'Blocks hardcoded GitLab runner/deploy/OAuth tokens from entering source',
  'no-hardcoded-newrelic-api-key':
    'Blocks hardcoded New Relic API keys from entering source',
  'no-hardcoded-dynatrace-token':
    'Blocks hardcoded Dynatrace tokens from entering source',
  'no-hardcoded-razorpay-live-key':
    'Blocks hardcoded Razorpay live keys from entering source',
  'no-hardcoded-flutterwave-live-key':
    'Blocks hardcoded Flutterwave live keys from entering source',
  'no-hardcoded-amqp-ftp-credentials':
    'Blocks embedded passwords in AMQP/FTP/SFTP URLs',
  'no-gcp-metadata-http-endpoint':
    'Blocks hardcoded GCP metadata SSRF URLs in source',
  'no-hardcoded-buildkite-token':
    'Blocks hardcoded Buildkite API tokens from entering source',
  'no-tls-reject-unauthorized-null':
    'Prevents disabling TLS verification via `rejectUnauthorized: null`',
  'no-plaintext-ldap-url':
    'Requires encrypted `ldaps://` for remote LDAP directories',
  'no-hardcoded-cloudinary-url':
    'Blocks hardcoded Cloudinary credential URLs from entering source',
  'no-hardcoded-vault-root-token':
    'Blocks hardcoded legacy Vault tokens from entering source',
})
