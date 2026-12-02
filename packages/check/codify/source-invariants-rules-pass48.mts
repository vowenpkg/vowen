/**
 * @file Pass 48 (Loops 941–960) authored-source Code-is-Law invariants:
 *   SaaS/AI/cloud credential secret bans (ElevenLabs, Voyage, W&B, Atlassian,
 *   Bitbucket, Asana, Airtable, Postman, HubSpot, Intercom, ClickUp,
 *   LaunchDarkly, Dropbox, Typeform, Mapbox, Plaid, AWS Bedrock), IPv6/Alibaba
 *   cloud IMDS SSRF endpoints, and plaintext `telnet://`.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass48SourceInvariantRuleId =
  | 'no-hardcoded-elevenlabs-api-key'
  | 'no-hardcoded-voyage-api-key'
  | 'no-hardcoded-wandb-api-key'
  | 'no-hardcoded-atlassian-api-token'
  | 'no-hardcoded-bitbucket-app-token'
  | 'no-hardcoded-asana-pat'
  | 'no-hardcoded-airtable-pat'
  | 'no-hardcoded-postman-api-key'
  | 'no-hardcoded-hubspot-pat'
  | 'no-hardcoded-intercom-token'
  | 'no-hardcoded-clickup-token'
  | 'no-hardcoded-launchdarkly-sdk-key'
  | 'no-hardcoded-dropbox-access-token'
  | 'no-hardcoded-typeform-pat'
  | 'no-hardcoded-mapbox-secret-token'
  | 'no-hardcoded-plaid-prod-token'
  | 'no-hardcoded-aws-bedrock-api-key'
  | 'no-aws-imds-ipv6-endpoint'
  | 'no-alibaba-metadata-http-endpoint'
  | 'no-plaintext-telnet-url'

export interface Pass48SourceInvariantRule {
  readonly id: Pass48SourceInvariantRuleId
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

function defPass48Rule(
  id: Pass48SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  allowStringStart = false,
): Pass48SourceInvariantRule {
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

export const PASS48_SOURCE_INVARIANT_RULES: readonly Pass48SourceInvariantRule[] =
  [
    defPass48Rule(
      'no-hardcoded-elevenlabs-api-key',
      'security',
      /['"]sk_[0-9a-f]{48}['"]/u,
      'Do not hardcode ElevenLabs API keys (`sk_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass48Rule(
      'no-hardcoded-voyage-api-key',
      'security',
      /['"]pa-[A-Za-z0-9_-]{32,}['"]/u,
      'Do not hardcode Voyage AI API keys (`pa-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass48Rule(
      'no-hardcoded-wandb-api-key',
      'security',
      /['"]wandb_v1_[A-Za-z0-9_-]{30,}['"]/u,
      'Do not hardcode Weights & Biases API tokens (`wandb_v1_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass48Rule(
      'no-hardcoded-atlassian-api-token',
      'security',
      /['"]ATATT3xFfGF0[A-Za-z0-9_=-]{40,}['"]/u,
      'Do not hardcode Atlassian API tokens (`ATATT3xFfGF0*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass48Rule(
      'no-hardcoded-bitbucket-app-token',
      'security',
      /['"]ATBB[A-Za-z0-9_-]{30,}['"]/u,
      'Do not hardcode Bitbucket app passwords/tokens (`ATBB*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass48Rule(
      'no-hardcoded-asana-pat',
      'security',
      /['"]2\/\d{15,}\/\d{15,}:[0-9a-f]{32}['"]/u,
      'Do not hardcode Asana personal access tokens in committed source.',
      'code-with-strings',
      true,
    ),
    defPass48Rule(
      'no-hardcoded-airtable-pat',
      'security',
      /['"]pat[A-Za-z0-9]{14}\.[0-9a-f]{64}['"]/u,
      'Do not hardcode Airtable personal access tokens (`pat*.*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass48Rule(
      'no-hardcoded-postman-api-key',
      'security',
      /['"]PMAK-[0-9a-f]{24}-[0-9a-f]{34}['"]/u,
      'Do not hardcode Postman API keys (`PMAK-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass48Rule(
      'no-hardcoded-hubspot-pat',
      'security',
      /['"]pat-(?:na1|eu1)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}['"]/u,
      'Do not hardcode HubSpot private app tokens (`pat-na1-*`/`pat-eu1-*`) in source.',
      'code-with-strings',
      true,
    ),
    defPass48Rule(
      'no-hardcoded-intercom-token',
      'security',
      /['"]dG9r:[0-9a-f]{40,}['"]/u,
      'Do not hardcode Intercom access tokens (`dG9r:*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass48Rule(
      'no-hardcoded-clickup-token',
      'security',
      /['"]pk_\d{6,}_[A-Z0-9]{32}['"]/u,
      'Do not hardcode ClickUp personal tokens (`pk_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass48Rule(
      'no-hardcoded-launchdarkly-sdk-key',
      'security',
      /['"]sdk-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}['"]/u,
      'Do not hardcode LaunchDarkly SDK keys (`sdk-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass48Rule(
      'no-hardcoded-dropbox-access-token',
      'security',
      /['"]sl\.[A-Za-z0-9_-]{80,}['"]/u,
      'Do not hardcode Dropbox access tokens (`sl.*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass48Rule(
      'no-hardcoded-typeform-pat',
      'security',
      /['"]tfp_[A-Za-z0-9_-]{40,}['"]/u,
      'Do not hardcode Typeform personal access tokens (`tfp_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass48Rule(
      'no-hardcoded-mapbox-secret-token',
      'security',
      /['"]sk\.eyJ[A-Za-z0-9_-]{40,}['"]/u,
      'Do not hardcode Mapbox secret tokens (`sk.eyJ*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass48Rule(
      'no-hardcoded-plaid-prod-token',
      'security',
      /['"]access-production-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}['"]/u,
      'Do not hardcode Plaid production access tokens (`access-production-*`) in source.',
      'code-with-strings',
      true,
    ),
    defPass48Rule(
      'no-hardcoded-aws-bedrock-api-key',
      'security',
      /['"]ABSK[A-Za-z0-9+/=]{32,}['"]/u,
      'Do not hardcode AWS Bedrock API keys (`ABSK*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass48Rule(
      'no-aws-imds-ipv6-endpoint',
      'security',
      /['"]http:\/\/\[fd00:ec2::254\]/u,
      'Avoid hardcoding AWS EC2 IPv6 metadata SSRF endpoint `http://[fd00:ec2::254]`.',
      'code-with-strings',
      true,
    ),
    defPass48Rule(
      'no-alibaba-metadata-http-endpoint',
      'security',
      /['"]http:\/\/100\.100\.100\.200\b/u,
      'Avoid hardcoding Alibaba Cloud metadata SSRF endpoint `http://100.100.100.200`.',
      'code-with-strings',
      true,
    ),
    defPass48Rule(
      'no-plaintext-telnet-url',
      'security',
      /['"]telnet:\/\/[A-Za-z0-9.-]+/u,
      'Avoid insecure plaintext `telnet://` endpoints; use SSH or TLS.',
      'code-with-strings',
      true,
    ),
  ] as const

export const PASS48_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass48SourceInvariantRuleId, string>
> = Object.freeze({
  'no-hardcoded-elevenlabs-api-key':
    'Blocks hardcoded ElevenLabs API keys from entering source',
  'no-hardcoded-voyage-api-key':
    'Blocks hardcoded Voyage AI API keys from entering source',
  'no-hardcoded-wandb-api-key':
    'Blocks hardcoded Weights & Biases API tokens from entering source',
  'no-hardcoded-atlassian-api-token':
    'Blocks hardcoded Atlassian API tokens from entering source',
  'no-hardcoded-bitbucket-app-token':
    'Blocks hardcoded Bitbucket tokens from entering source',
  'no-hardcoded-asana-pat': 'Blocks hardcoded Asana PATs from entering source',
  'no-hardcoded-airtable-pat':
    'Blocks hardcoded Airtable PATs from entering source',
  'no-hardcoded-postman-api-key':
    'Blocks hardcoded Postman API keys from entering source',
  'no-hardcoded-hubspot-pat':
    'Blocks hardcoded HubSpot private app tokens from entering source',
  'no-hardcoded-intercom-token':
    'Blocks hardcoded Intercom access tokens from entering source',
  'no-hardcoded-clickup-token':
    'Blocks hardcoded ClickUp personal tokens from entering source',
  'no-hardcoded-launchdarkly-sdk-key':
    'Blocks hardcoded LaunchDarkly SDK keys from entering source',
  'no-hardcoded-dropbox-access-token':
    'Blocks hardcoded Dropbox access tokens from entering source',
  'no-hardcoded-typeform-pat':
    'Blocks hardcoded Typeform PATs from entering source',
  'no-hardcoded-mapbox-secret-token':
    'Blocks hardcoded Mapbox secret tokens from entering source',
  'no-hardcoded-plaid-prod-token':
    'Blocks hardcoded Plaid production tokens from entering source',
  'no-hardcoded-aws-bedrock-api-key':
    'Blocks hardcoded AWS Bedrock API keys from entering source',
  'no-aws-imds-ipv6-endpoint':
    'Blocks hardcoded AWS EC2 IPv6 IMDS SSRF URLs in source',
  'no-alibaba-metadata-http-endpoint':
    'Blocks hardcoded Alibaba Cloud IMDS SSRF URLs in source',
  'no-plaintext-telnet-url':
    'Blocks insecure plaintext `telnet://` endpoints in source',
})
