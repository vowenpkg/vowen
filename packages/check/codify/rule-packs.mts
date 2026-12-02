#!/usr/bin/env node
/**
 * @file Declarative rule-pack catalog powered by `rule-engine.mts`: encodes 10
 *   infrastructure, database, proxy, secrets, and observability config laws in
 *   one compact, zero-boilerplate module.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { readFlagValue, withRepoFileIndex } from './shared.mts'
import { defineLineChecker, runSectionCli } from './rule-engine.mts'
import type {
  DeclarativeChecker,
  RuleCheckSummary,
  RuleViolation,
} from './rule-engine.mts'
import { CICD_OPS_RULE_PACKS } from './rule-packs-cicd-ops.mts'
import { CLOUD_GATEWAY_RULE_PACKS } from './rule-packs-cloud.mts'
import { DATA_ML_RULE_PACKS } from './rule-packs-data-ml.mts'
import { DATA_INFRA_RULE_PACKS } from './rule-packs-data.mts'
import { ECOSYSTEM_RULE_PACKS } from './rule-packs-ecosystem.mts'
import { INFRA_EDGE_RULE_PACKS } from './rule-packs-infra-edge.mts'
import { PLATFORM_RULE_PACKS } from './rule-packs-platform.mts'
import { APP_SECURITY_RULE_PACKS } from './rule-packs-security.mts'

const HTTP_REMOTE_RE = /\bhttp:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu

export const INFRA_CORE_RULE_PACKS: readonly DeclarativeChecker[] = [
  defineLineChecker({
    id: 'ssh-config',
    label: 'SSH config',
    target: { kind: 'names', names: new Set(['sshd_config', 'ssh_config']) },
    rules: [
      {
        rule: 'ssh-permit-root-login',
        re: /^PermitRootLogin\s+yes\b/iu,
        message:
          'Set PermitRootLogin no (or prohibit-password) in sshd_config.',
      },
      {
        rule: 'ssh-password-auth-enabled',
        re: /^PasswordAuthentication\s+yes\b/iu,
        message: 'Disable PasswordAuthentication in favor of SSH keys.',
      },
      {
        rule: 'ssh-permit-empty-passwords',
        re: /^PermitEmptyPasswords\s+yes\b/iu,
        message: 'Never allow PermitEmptyPasswords yes in sshd_config.',
      },
      {
        rule: 'ssh-strict-host-key-off',
        re: /^StrictHostKeyChecking\s+no\b/iu,
        message: 'Keep StrictHostKeyChecking enabled in ssh_config.',
      },
    ],
  }),
  defineLineChecker({
    id: 'redis-config',
    label: 'Redis config',
    target: { kind: 'names', names: new Set(['redis.conf']) },
    rules: [
      {
        rule: 'redis-protected-mode-off',
        re: /^protected-mode\s+no\b/iu,
        message: 'Keep protected-mode yes in redis.conf.',
      },
      {
        rule: 'redis-public-bind',
        re: /^bind\s+(?:0\.0\.0\.0|::)(?:\s|$)/iu,
        message: 'Avoid binding Redis publicly to 0.0.0.0 or ::.',
      },
      {
        rule: 'redis-tls-auth-disabled',
        re: /^tls-auth-clients\s+no\b/iu,
        message: 'Keep tls-auth-clients enabled for Redis TLS.',
      },
    ],
  }),
  defineLineChecker({
    id: 'postgres-config',
    label: 'PostgreSQL config',
    target: {
      kind: 'names',
      names: new Set(['postgresql.conf', 'pg_hba.conf']),
    },
    rules: [
      {
        rule: 'postgres-ssl-disabled',
        re: /^ssl\s*=\s*(?:off|false)\b/iu,
        message: 'Keep ssl = on in postgresql.conf.',
      },
      {
        rule: 'postgres-trust-auth',
        re: /^(?:host|hostssl|hostnossl)\s+\S+\s+\S+\s+\S+\s+trust\b/iu,
        message: 'Avoid passwordless "trust" authentication in pg_hba.conf.',
      },
    ],
  }),
  defineLineChecker({
    id: 'otel-config',
    label: 'OpenTelemetry Collector',
    target: {
      kind: 'names',
      names: new Set([
        'otel-collector.yaml',
        'otel-collector-config.yaml',
        'otel-collector.yml',
      ]),
    },
    rules: [
      {
        rule: 'otel-tls-insecure',
        re: /\b(?:insecure|insecure_skip_verify)\s*:\s*true\b/iu,
        message:
          'Keep TLS verification enabled in OpenTelemetry Collector config.',
      },
      {
        rule: 'otel-plaintext-endpoint',
        re: /\bendpoint\s*:\s*['"]?http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
        message: 'Use https:// for remote OpenTelemetry Collector endpoints.',
      },
    ],
  }),
  defineLineChecker({
    id: 'sops-config',
    label: 'SOPS config',
    target: { kind: 'exact', paths: ['.sops.yaml', '.sops.yml'] },
    rules: [
      {
        rule: 'sops-unencrypted-wildcard',
        re: /\bunencrypted_regex\s*:\s*['"]?\.\*['"]?\s*$/u,
        message: 'Never set unencrypted_regex: .* in .sops.yaml.',
      },
      {
        rule: 'sops-plaintext-kms',
        re: HTTP_REMOTE_RE,
        message: 'Use https:// for SOPS KMS/Vault endpoints.',
      },
    ],
  }),
  defineLineChecker({
    id: 'dbt-project',
    label: 'dbt config',
    target: { kind: 'exact', paths: ['dbt_project.yml', 'profiles.yml'] },
    rules: [
      {
        rule: 'dbt-ssl-disabled',
        re: /\bsslmode\s*:\s*['"]?disable['"]?\b/iu,
        message: 'Require SSL (sslmode: require/verify-full) in dbt profiles.',
      },
      {
        rule: 'dbt-plaintext-password',
        re: /^(?:pass|password)\s*:\s*(?!['"]?\{\{\s*env_var)[^\s#]+/iu,
        message:
          'Use {{ env_var(...) }} instead of plaintext passwords in dbt profiles.',
      },
    ],
  }),
  defineLineChecker({
    id: 'traefik-config',
    label: 'Traefik config',
    target: {
      kind: 'names',
      names: new Set(['traefik.yml', 'traefik.yaml', 'traefik.toml']),
    },
    rules: [
      {
        rule: 'traefik-insecure-api',
        re: /\binsecure\s*[:=]\s*true\b/iu,
        message: 'Do not enable Traefik api.insecure: true.',
      },
      {
        rule: 'traefik-tls-skip-verify',
        re: /\binsecureSkipVerify\s*[:=]\s*true\b/iu,
        message: 'Do not set insecureSkipVerify: true in Traefik.',
      },
      {
        rule: 'traefik-weak-tls',
        re: /\bminVersion\s*[:=]\s*['"]?VersionTLS1[01]['"]?\b/u,
        message: 'Require VersionTLS12 or VersionTLS13 in Traefik.',
      },
    ],
  }),
  defineLineChecker({
    id: 'envoy-config',
    label: 'Envoy config',
    target: { kind: 'names', names: new Set(['envoy.yaml', 'envoy.yml']) },
    rules: [
      {
        rule: 'envoy-weak-tls',
        re: /\bminimum_protocol_version\s*:\s*TLSv1_[01]\b/u,
        message: 'Require TLSv1_2 or TLSv1_3 in Envoy TLS configuration.',
      },
      {
        rule: 'envoy-public-admin',
        re: /\baddress\s*:\s*['"]?0\.0\.0\.0['"]?\s*$/u,
        message: 'Avoid binding Envoy admin listeners to 0.0.0.0.',
      },
    ],
  }),
  defineLineChecker({
    id: 'sentry-config',
    label: 'Sentry CLI config',
    target: { kind: 'exact', paths: ['.sentryclirc', 'sentry.properties'] },
    rules: [
      {
        rule: 'sentry-hardcoded-token',
        re: /^(?:token|auth\.token)\s*=\s*(?!\$)\S+/iu,
        message:
          'Pass SENTRY_AUTH_TOKEN via environment instead of committing it.',
      },
      {
        rule: 'sentry-plaintext-url',
        re: HTTP_REMOTE_RE,
        message: 'Use https:// for Sentry server URLs.',
      },
    ],
  }),
  defineLineChecker({
    id: 'datadog-config',
    label: 'Datadog Agent config',
    target: { kind: 'names', names: new Set(['datadog.yaml', 'datadog.yml']) },
    rules: [
      {
        rule: 'datadog-hardcoded-key',
        re: /^(?:api_key|app_key)\s*:\s*['"]?(?!ENC\[|\$)[A-Za-z0-9]{16,}['"]?\s*$/u,
        message:
          'Use Datadog ENC[...] secret backend or env vars instead of committed API keys.',
      },
      {
        rule: 'datadog-skip-ssl',
        re: /\bskip_ssl_validation\s*:\s*true\b/iu,
        message: 'Keep skip_ssl_validation: false in datadog.yaml.',
      },
      {
        rule: 'datadog-plaintext-url',
        re: HTTP_REMOTE_RE,
        message: 'Use https:// for Datadog endpoints.',
      },
    ],
  }),
]

export const RULE_PACK_CATEGORIES = {
  'infra-core': INFRA_CORE_RULE_PACKS,
  'data-stores': DATA_INFRA_RULE_PACKS,
  'app-platform': PLATFORM_RULE_PACKS,
  'cloud-mesh': CLOUD_GATEWAY_RULE_PACKS,
  'app-security': APP_SECURITY_RULE_PACKS,
  'cicd-ops': CICD_OPS_RULE_PACKS,
  'k8s-supply-chain': ECOSYSTEM_RULE_PACKS,
  'data-ml': DATA_ML_RULE_PACKS,
  'network-edge': INFRA_EDGE_RULE_PACKS,
} as const satisfies Record<string, readonly DeclarativeChecker[]>

export type RulePackCategory = keyof typeof RULE_PACK_CATEGORIES

export const RULE_PACK_CATEGORY_NAMES = Object.keys(
  RULE_PACK_CATEGORIES,
) as readonly RulePackCategory[]

export const DECLARATIVE_RULE_PACKS: readonly DeclarativeChecker[] =
  Object.values(RULE_PACK_CATEGORIES).flat()

export interface RulePacksSummary extends RuleCheckSummary {
  checkedPacks: number
  category?: RulePackCategory
}

export function checkDeclarativeRulePacks(
  rootDir = REPO_ROOT,
  options: { category?: RulePackCategory } = {},
): RulePacksSummary {
  const packs = options.category
    ? RULE_PACK_CATEGORIES[options.category]
    : DECLARATIVE_RULE_PACKS
  return withRepoFileIndex(rootDir, () => {
    let checkedFiles = 0
    const violations: RuleViolation[] = []
    for (const pack of packs) {
      const res = pack.check(rootDir)
      checkedFiles += res.checkedFiles
      violations.push(...res.violations)
    }
    return {
      ok: violations.length === 0,
      checkedPacks: packs.length,
      ...(options.category ? { category: options.category } : {}),
      checkedFiles,
      violations,
    }
  })
}

export function runCheckRulePacksCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  if (args.includes('--list-categories')) {
    console.log(RULE_PACK_CATEGORY_NAMES.join('\n'))
    return 0
  }
  const rawCategory = readFlagValue(args, '--category')
  if (rawCategory && !Object.hasOwn(RULE_PACK_CATEGORIES, rawCategory)) {
    console.error(
      `Unknown rule-pack category "${rawCategory}". Available: ${RULE_PACK_CATEGORY_NAMES.join(', ')}`,
    )
    return 1
  }
  const category = rawCategory as RulePackCategory | undefined
  const summary = checkDeclarativeRulePacks(
    rootDir,
    category ? { category } : {},
  )
  const label = category
    ? `Declarative rule packs (${category})`
    : 'Declarative rule packs'
  return runSectionCli(label, summary, args)
}

const meta: ScriptMeta = {
  describe:
    'Run all 90 declarative config security rule packs across 9 categories in a single repo pass',
  help: 'Usage: node rule-packs.mts [--category <name>] [--list-categories] [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckRulePacksCli, meta)
}
