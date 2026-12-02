/**
 * @file Pass 53 (Loops 1,041–1,060) authored-source Code-is-Law invariants:
 *   registry/cloud/SaaS secret bans (Brevo, Linear OAuth, NuGet, Crates.io,
 *   Clojars, Fly.io, Vercel Blob, SonarQube, ReadMe, Contentful, Honeycomb,
 *   Axiom, Inngest, Trigger.dev, Prefect, 1Password SA, Azure Storage),
 *   Oracle/Tencent cloud IMDS SSRF endpoints, and `gopher://`/`tftp://`.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass53SourceInvariantRuleId =
  | 'no-hardcoded-brevo-api-key'
  | 'no-hardcoded-linear-oauth-token'
  | 'no-hardcoded-nuget-api-key'
  | 'no-hardcoded-crates-io-token'
  | 'no-hardcoded-clojars-deploy-token'
  | 'no-hardcoded-fly-io-token'
  | 'no-hardcoded-vercel-blob-rw-token'
  | 'no-hardcoded-sonarqube-token'
  | 'no-hardcoded-readme-api-key'
  | 'no-hardcoded-contentful-cma-token'
  | 'no-hardcoded-honeycomb-ingest-key'
  | 'no-hardcoded-axiom-api-token'
  | 'no-hardcoded-inngest-signing-key'
  | 'no-hardcoded-trigger-dev-secret-key'
  | 'no-hardcoded-prefect-api-key'
  | 'no-hardcoded-1password-sa-token'
  | 'no-hardcoded-azure-storage-conn-str'
  | 'no-oracle-legacy-metadata-http-endpoint'
  | 'no-tencent-metadata-http-endpoint'
  | 'no-ssrf-gopher-or-tftp-url'

export interface Pass53SourceInvariantRule {
  readonly id: Pass53SourceInvariantRuleId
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

function defPass53Rule(
  id: Pass53SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  allowStringStart = false,
): Pass53SourceInvariantRule {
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

export const PASS53_SOURCE_INVARIANT_RULES: readonly Pass53SourceInvariantRule[] =
  [
    defPass53Rule(
      'no-hardcoded-brevo-api-key',
      'security',
      /['"]xkeysib-[0-9a-f]{64}-[A-Za-z0-9]{16}['"]/u,
      'Do not hardcode Brevo/Sendinblue API keys (`xkeysib-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass53Rule(
      'no-hardcoded-linear-oauth-token',
      'security',
      /['"]lin_oauth_[0-9a-f]{64}['"]/u,
      'Do not hardcode Linear OAuth tokens (`lin_oauth_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass53Rule(
      'no-hardcoded-nuget-api-key',
      'security',
      /['"]oy2[a-z0-9]{43}['"]/u,
      'Do not hardcode NuGet API keys (`oy2*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass53Rule(
      'no-hardcoded-crates-io-token',
      'security',
      /['"]cio[A-Za-z0-9]{32}['"]/u,
      'Do not hardcode Crates.io registry tokens (`cio*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass53Rule(
      'no-hardcoded-clojars-deploy-token',
      'security',
      /['"]CLOJARS_[0-9a-f]{60}['"]/u,
      'Do not hardcode Clojars deploy tokens (`CLOJARS_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass53Rule(
      'no-hardcoded-fly-io-token',
      'security',
      /['"](?:fo1_[A-Za-z0-9_-]{40,}|fm1[ar]_[A-Za-z0-9+/=]{40,})['"]/u,
      'Do not hardcode Fly.io API/macaroon tokens (`fo1_*`/`fm1*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass53Rule(
      'no-hardcoded-vercel-blob-rw-token',
      'security',
      /['"]vercel_blob_rw_[A-Za-z0-9]{8,}_[A-Za-z0-9]{20,}['"]/u,
      'Do not hardcode Vercel Blob read-write tokens (`vercel_blob_rw_*`) in source.',
      'code-with-strings',
      true,
    ),
    defPass53Rule(
      'no-hardcoded-sonarqube-token',
      'security',
      /['"]sq[upa]_[0-9a-f]{40}['"]/u,
      'Do not hardcode SonarQube/SonarCloud tokens (`squ_*`/`sqp_*`/`sqa_*`) in source.',
      'code-with-strings',
      true,
    ),
    defPass53Rule(
      'no-hardcoded-readme-api-key',
      'security',
      /['"]rdme_[a-z0-9]{70}['"]/u,
      'Do not hardcode ReadMe API keys (`rdme_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass53Rule(
      'no-hardcoded-contentful-cma-token',
      'security',
      /['"]CFPAT-[A-Za-z0-9_-]{43}['"]/u,
      'Do not hardcode Contentful CMA tokens (`CFPAT-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass53Rule(
      'no-hardcoded-honeycomb-ingest-key',
      'security',
      /['"]hcaik_01[A-Za-z0-9]{50,}['"]/u,
      'Do not hardcode Honeycomb ingest keys (`hcaik_01*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass53Rule(
      'no-hardcoded-axiom-api-token',
      'security',
      /['"]xaat-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}['"]/u,
      'Do not hardcode Axiom API tokens (`xaat-*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass53Rule(
      'no-hardcoded-inngest-signing-key',
      'security',
      /['"]signkey-prod-[0-9a-f]{64}['"]/u,
      'Do not hardcode Inngest production signing keys (`signkey-prod-*`) in source.',
      'code-with-strings',
      true,
    ),
    defPass53Rule(
      'no-hardcoded-trigger-dev-secret-key',
      'security',
      /['"]tr_prod_[A-Za-z0-9]{20,}['"]/u,
      'Do not hardcode Trigger.dev production secret keys (`tr_prod_*`) in source.',
      'code-with-strings',
      true,
    ),
    defPass53Rule(
      'no-hardcoded-prefect-api-key',
      'security',
      /['"]pnu_[A-Za-z0-9]{36}['"]/u,
      'Do not hardcode Prefect Cloud API keys (`pnu_*`) in committed source.',
      'code-with-strings',
      true,
    ),
    defPass53Rule(
      'no-hardcoded-1password-sa-token',
      'security',
      /['"]ops_eyJ[A-Za-z0-9+/=_-]{80,}['"]/u,
      'Do not hardcode 1Password Service Account tokens (`ops_eyJ*`) in source.',
      'code-with-strings',
      true,
    ),
    defPass53Rule(
      'no-hardcoded-azure-storage-conn-str',
      'security',
      /['"]DefaultEndpointsProtocol=https?;AccountName=[^;'"\n]+;AccountKey=[A-Za-z0-9+/=]{40,}/u,
      'Do not hardcode Azure Storage connection strings with `AccountKey` in source.',
      'code-with-strings',
      true,
    ),
    defPass53Rule(
      'no-oracle-legacy-metadata-http-endpoint',
      'security',
      /['"]http:\/\/192\.0\.0\.192\b/u,
      'Avoid hardcoding legacy cloud IMDS SSRF endpoint `http://192.0.0.192`.',
      'code-with-strings',
      true,
    ),
    defPass53Rule(
      'no-tencent-metadata-http-endpoint',
      'security',
      /['"]http:\/\/metadata\.tencentyun\.com\b/u,
      'Avoid hardcoding Tencent Cloud metadata SSRF endpoint `http://metadata.tencentyun.com`.',
      'code-with-strings',
      true,
    ),
    defPass53Rule(
      'no-ssrf-gopher-or-tftp-url',
      'security',
      /['"](?:gopher|tftp):\/\/[A-Za-z0-9.-]+/u,
      'Avoid SSRF-prone plaintext `gopher://` / `tftp://` URLs in committed source.',
      'code-with-strings',
      true,
    ),
  ] as const

export const PASS53_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass53SourceInvariantRuleId, string>
> = Object.freeze({
  'no-hardcoded-brevo-api-key':
    'Blocks hardcoded Brevo API keys from entering source',
  'no-hardcoded-linear-oauth-token':
    'Blocks hardcoded Linear OAuth tokens from entering source',
  'no-hardcoded-nuget-api-key':
    'Blocks hardcoded NuGet API keys from entering source',
  'no-hardcoded-crates-io-token':
    'Blocks hardcoded Crates.io registry tokens from entering source',
  'no-hardcoded-clojars-deploy-token':
    'Blocks hardcoded Clojars deploy tokens from entering source',
  'no-hardcoded-fly-io-token':
    'Blocks hardcoded Fly.io tokens from entering source',
  'no-hardcoded-vercel-blob-rw-token':
    'Blocks hardcoded Vercel Blob RW tokens from entering source',
  'no-hardcoded-sonarqube-token':
    'Blocks hardcoded SonarQube/SonarCloud tokens from entering source',
  'no-hardcoded-readme-api-key':
    'Blocks hardcoded ReadMe API keys from entering source',
  'no-hardcoded-contentful-cma-token':
    'Blocks hardcoded Contentful CMA tokens from entering source',
  'no-hardcoded-honeycomb-ingest-key':
    'Blocks hardcoded Honeycomb ingest keys from entering source',
  'no-hardcoded-axiom-api-token':
    'Blocks hardcoded Axiom API tokens from entering source',
  'no-hardcoded-inngest-signing-key':
    'Blocks hardcoded Inngest signing keys from entering source',
  'no-hardcoded-trigger-dev-secret-key':
    'Blocks hardcoded Trigger.dev secret keys from entering source',
  'no-hardcoded-prefect-api-key':
    'Blocks hardcoded Prefect Cloud API keys from entering source',
  'no-hardcoded-1password-sa-token':
    'Blocks hardcoded 1Password Service Account tokens from entering source',
  'no-hardcoded-azure-storage-conn-str':
    'Blocks hardcoded Azure Storage connection strings from entering source',
  'no-oracle-legacy-metadata-http-endpoint':
    'Blocks legacy `http://192.0.0.192` cloud IMDS SSRF URLs',
  'no-tencent-metadata-http-endpoint':
    'Blocks Tencent Cloud IMDS SSRF URLs in source',
  'no-ssrf-gopher-or-tftp-url':
    'Blocks SSRF-prone `gopher://` and `tftp://` endpoints in source',
})
