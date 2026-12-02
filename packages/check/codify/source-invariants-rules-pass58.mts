/**
 * @file Pass 58 (Loops 1,141–1,160) authored-source Code-is-Law invariants:
 *   cloud/DevOps/AI credential secret bans (Fastmail, GitLab feed/trigger/mail,
 *   JFrog API & identity, Terraform Cloud, Harness, Infisical, Databricks
 *   OAuth, Telegram bot, Cloudflare Origin CA, EasyPost, Duffel, Cal.com,
 *   Together AI, Jina AI, Browserbase, Stytch), AWS ECS metadata SSRF,
 *   unencrypted Docker TCP 2375, and `dict://`/`rsh://` SSRF URLs.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass58SourceInvariantRuleId =
  | 'no-hardcoded-fastmail-api-token'
  | 'no-hardcoded-gitlab-feed-trigger-token'
  | 'no-hardcoded-jfrog-api-key'
  | 'no-hardcoded-jfrog-identity-token'
  | 'no-hardcoded-terraform-cloud-token'
  | 'no-hardcoded-harness-pat'
  | 'no-hardcoded-infisical-service-token'
  | 'no-hardcoded-databricks-oauth-secret'
  | 'no-hardcoded-telegram-bot-token'
  | 'no-hardcoded-cloudflare-origin-ca-key'
  | 'no-hardcoded-easypost-api-key'
  | 'no-hardcoded-duffel-live-token'
  | 'no-hardcoded-calcom-live-api-key'
  | 'no-hardcoded-together-ai-api-key'
  | 'no-hardcoded-jina-ai-api-key'
  | 'no-hardcoded-browserbase-live-key'
  | 'no-hardcoded-stytch-live-secret'
  | 'no-aws-ecs-metadata-http-endpoint'
  | 'no-unencrypted-docker-tcp-socket'
  | 'no-ssrf-dict-or-rsh-url'

export interface Pass58SourceInvariantRule {
  readonly id: Pass58SourceInvariantRuleId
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

function defPass58Rule(
  id: Pass58SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  allowStringStart = false,
): Pass58SourceInvariantRule {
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

export const PASS58_SOURCE_INVARIANT_RULES: readonly Pass58SourceInvariantRule[] =
  [
    defPass58Rule(
      'no-hardcoded-fastmail-api-token',
      'security',
      /['"]fmu1-[0-9a-f]{8}-[0-9a-f]{32}-0-[0-9a-f]{32}['"]/u,
      'Do not hardcode Fastmail JMAP API tokens (`fmu1-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass58Rule(
      'no-hardcoded-gitlab-feed-trigger-token',
      'security',
      /['"]gl(?:ft|ptt|imt)-[A-Za-z0-9_-]{20,}['"]/u,
      'Do not hardcode GitLab feed/pipeline-trigger/incoming-mail tokens in source.',
      'code-with-strings',
      true,
    ),
    defPass58Rule(
      'no-hardcoded-jfrog-api-key',
      'security',
      /['"]AKCp[A-Za-z0-9]{65,}['"]/u,
      'Do not hardcode JFrog Artifactory API keys (`AKCp*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass58Rule(
      'no-hardcoded-jfrog-identity-token',
      'security',
      /['"]cmVmdGtuOjAx:[A-Za-z0-9+/=]{50,}['"]/u,
      'Do not hardcode JFrog reference/identity tokens (`cmVmdGtuOjAx:*`) in source.',
      'code-with-strings',
      true,
    ),
    defPass58Rule(
      'no-hardcoded-terraform-cloud-token',
      'security',
      /['"][A-Za-z0-9]{14}\.atlasv1\.[A-Za-z0-9_-]{60,}['"]/u,
      'Do not hardcode Terraform Cloud/Enterprise API tokens (`*.atlasv1.*`) in source.',
      'code-with-strings',
      true,
    ),
    defPass58Rule(
      'no-hardcoded-harness-pat',
      'security',
      /['"]pat\.[A-Za-z0-9]{22}\.[0-9a-f]{24}\.[A-Za-z0-9]{20}['"]/u,
      'Do not hardcode Harness personal access tokens (`pat.*.*.*`) in source.',
      'code-with-strings',
      true,
    ),
    defPass58Rule(
      'no-hardcoded-infisical-service-token',
      'security',
      /['"]st\.[0-9a-f]{24}\.[0-9a-f]{32}\.[0-9a-f]{32}['"]/u,
      'Do not hardcode Infisical service tokens (`st.*.*.*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass58Rule(
      'no-hardcoded-databricks-oauth-secret',
      'security',
      /['"]dose[0-9a-f]{32}['"]/u,
      'Do not hardcode Databricks OAuth client secrets (`dose*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass58Rule(
      'no-hardcoded-telegram-bot-token',
      'security',
      /['"]\d{8,10}:AA[A-Za-z0-9_-]{33}['"]/u,
      'Do not hardcode Telegram bot API tokens (`<id>:AA*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass58Rule(
      'no-hardcoded-cloudflare-origin-ca-key',
      'security',
      /['"]v1\.0-[0-9a-f]{24}-[0-9a-f]{100,}['"]/u,
      'Do not hardcode Cloudflare Origin CA keys (`v1.0-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass58Rule(
      'no-hardcoded-easypost-api-key',
      'security',
      /['"]EZAK[A-Za-z0-9]{54}['"]/u,
      'Do not hardcode EasyPost production API keys (`EZAK*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass58Rule(
      'no-hardcoded-duffel-live-token',
      'security',
      /['"]duffel_live_[A-Za-z0-9_-]{40,}['"]/u,
      'Do not hardcode Duffel live API tokens (`duffel_live_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass58Rule(
      'no-hardcoded-calcom-live-api-key',
      'security',
      /['"]cal_live_[0-9a-f]{32}['"]/u,
      'Do not hardcode Cal.com live API keys (`cal_live_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass58Rule(
      'no-hardcoded-together-ai-api-key',
      'security',
      /['"]tgp_v1_[A-Za-z0-9_-]{40,}['"]/u,
      'Do not hardcode Together AI API keys (`tgp_v1_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass58Rule(
      'no-hardcoded-jina-ai-api-key',
      'security',
      /['"]jina_[0-9a-f]{32}[A-Za-z0-9_-]{10,}['"]/u,
      'Do not hardcode Jina AI API keys (`jina_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass58Rule(
      'no-hardcoded-browserbase-live-key',
      'security',
      /['"]bb_live_[A-Za-z0-9_-]{24,}['"]/u,
      'Do not hardcode Browserbase live API keys (`bb_live_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass58Rule(
      'no-hardcoded-stytch-live-secret',
      'security',
      /['"]secret-live-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}['"]/u,
      'Do not hardcode Stytch live secrets (`secret-live-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass58Rule(
      'no-aws-ecs-metadata-http-endpoint',
      'security',
      /['"]http:\/\/169\.254\.170\.2\b/u,
      'Avoid hardcoding AWS ECS container credential SSRF endpoint `http://169.254.170.2`.',
      'code-with-strings',
      true,
    ),
    defPass58Rule(
      'no-unencrypted-docker-tcp-socket',
      'security',
      /['"]tcp:\/\/(?:0\.0\.0\.0|127\.0\.0\.1|localhost):2375\b/u,
      'Avoid unencrypted Docker daemon TCP socket `:2375`; use TLS `:2376` or a local Unix socket.',
      'code-with-strings',
      true,
    ),
    defPass58Rule(
      'no-ssrf-dict-or-rsh-url',
      'security',
      /['"](?:dict|rsh):\/\/[A-Za-z0-9.-]+/u,
      'Avoid SSRF-prone plaintext `dict://` / `rsh://` endpoints in committed source.',
      'code-with-strings',
      true,
    ),
  ] as const

export const PASS58_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass58SourceInvariantRuleId, string>
> = Object.freeze({
  'no-hardcoded-fastmail-api-token':
    'Blocks hardcoded Fastmail API tokens from entering source',
  'no-hardcoded-gitlab-feed-trigger-token':
    'Blocks hardcoded GitLab feed/trigger/mail tokens from entering source',
  'no-hardcoded-jfrog-api-key':
    'Blocks hardcoded JFrog API keys from entering source',
  'no-hardcoded-jfrog-identity-token':
    'Blocks hardcoded JFrog identity tokens from entering source',
  'no-hardcoded-terraform-cloud-token':
    'Blocks hardcoded Terraform Cloud API tokens from entering source',
  'no-hardcoded-harness-pat':
    'Blocks hardcoded Harness PATs from entering source',
  'no-hardcoded-infisical-service-token':
    'Blocks hardcoded Infisical service tokens from entering source',
  'no-hardcoded-databricks-oauth-secret':
    'Blocks hardcoded Databricks OAuth secrets from entering source',
  'no-hardcoded-telegram-bot-token':
    'Blocks hardcoded Telegram bot tokens from entering source',
  'no-hardcoded-cloudflare-origin-ca-key':
    'Blocks hardcoded Cloudflare Origin CA keys from entering source',
  'no-hardcoded-easypost-api-key':
    'Blocks hardcoded EasyPost API keys from entering source',
  'no-hardcoded-duffel-live-token':
    'Blocks hardcoded Duffel live tokens from entering source',
  'no-hardcoded-calcom-live-api-key':
    'Blocks hardcoded Cal.com live API keys from entering source',
  'no-hardcoded-together-ai-api-key':
    'Blocks hardcoded Together AI API keys from entering source',
  'no-hardcoded-jina-ai-api-key':
    'Blocks hardcoded Jina AI API keys from entering source',
  'no-hardcoded-browserbase-live-key':
    'Blocks hardcoded Browserbase live keys from entering source',
  'no-hardcoded-stytch-live-secret':
    'Blocks hardcoded Stytch live secrets from entering source',
  'no-aws-ecs-metadata-http-endpoint':
    'Blocks AWS ECS metadata SSRF URLs in source',
  'no-unencrypted-docker-tcp-socket':
    'Blocks unencrypted Docker daemon TCP port 2375 URLs',
  'no-ssrf-dict-or-rsh-url':
    'Blocks SSRF-prone `dict://` and `rsh://` URLs in source',
})
