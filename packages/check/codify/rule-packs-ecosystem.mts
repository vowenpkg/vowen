/**
 * @file Declarative rule packs for Kubernetes policy/runtime security,
 *   vulnerability/secret scanners, OIDC/GraphQL gateways, workers, Nix, and
 *   HashiCorp Boundary/Waypoint configs (10 packs).
 */

import { defineLineChecker } from './rule-engine.mts'
import type { DeclarativeChecker } from './rule-engine.mts'

const CERT_MANAGER_FILES = new Set([
  'cluster-issuer.yaml',
  'clusterissuer.yaml',
  'issuer.yaml',
  'certificate.yaml',
])
const FALCO_FILES = new Set([
  'falco.yaml',
  'falco_rules.yaml',
  'falco_rules.local.yaml',
])
const SCANNER_FILES = new Set([
  'trivy.yaml',
  'trivy.yml',
  '.trivyignore',
  '.grype.yaml',
  'grype.yaml',
])
const SECRET_SCANNER_FILES = new Set([
  '.gitleaks.toml',
  'gitleaks.toml',
  '.trufflehog.yaml',
  'trufflehog.yaml',
])
const OIDC_FILES = new Set([
  'oauth2-proxy.cfg',
  'oidc.yaml',
  'oidc.json',
  'tenant.yaml',
  'tenant.json',
])
const APOLLO_MESH_FILES = new Set([
  'router.yaml',
  'supergraph.yaml',
  'apollo.config.js',
  'apollo.config.cjs',
  'apollo.config.mjs',
  '.meshrc.yaml',
  '.meshrc.yml',
])
const WORKER_FILES = new Set([
  'celeryconfig.py',
  'temporal.yaml',
  'temporal-config.yaml',
])
const NIX_CONF_FILES = new Set(['nix.conf', 'devenv.yaml'])
const BOUNDARY_WAYPOINT_FILES = new Set(['boundary.hcl', 'waypoint.hcl'])

export const ECOSYSTEM_RULE_PACKS: readonly DeclarativeChecker[] = [
  defineLineChecker({
    id: 'cert-manager-config',
    label: 'cert-manager config',
    target: { kind: 'names', names: CERT_MANAGER_FILES },
    rules: [
      {
        rule: 'certmanager-deprecated-acme-v01',
        re: /acme-v01\.api\.letsencrypt\.org/iu,
        message:
          'Replace retired ACME v01 Let’s Encrypt endpoint with ACME v02.',
      },
      {
        rule: 'certmanager-insecure-skip-verify',
        re: /^\s*skipTLSVerify\s*:\s*true\b/iu,
        message: 'Do not set skipTLSVerify: true in cert-manager issuers.',
      },
      {
        rule: 'certmanager-weak-key-size',
        re: /^\s*size\s*:\s*(?:512|1024)\b/u,
        message:
          'Use RSA >= 2048 bits (or ECDSA) for cert-manager privateKey.size.',
      },
      {
        rule: 'certmanager-plaintext-server',
        re: /^\s*server\s*:\s*['"]?http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
        message: 'Use https:// for cert-manager ACME/Vault issuer server URLs.',
      },
    ],
  }),
  defineLineChecker({
    id: 'kyverno-policy',
    label: 'Kyverno policy',
    target: {
      kind: 'exts',
      exts: ['.yml', '.yaml'],
      filter: name => /^(?:kyverno|clusterpolicy).*\.ya?ml$/iu.test(name),
    },
    rules: [
      {
        rule: 'kyverno-failure-policy-ignore',
        re: /^\s*failurePolicy\s*:\s*Ignore\b/iu,
        message:
          'Avoid failurePolicy: Ignore in Kyverno admission policies; fail closed.',
      },
      {
        rule: 'kyverno-verify-images-disabled',
        re: /^\s*(?:verifyDigest|mutateDigest|required)\s*:\s*false\b/iu,
        message:
          'Keep image digest verification and enforcement enabled in Kyverno verifyImages rules.',
      },
      {
        rule: 'kyverno-background-disabled',
        re: /^\s*background\s*:\s*false\b/iu,
        message:
          'Keep background: true on Kyverno policies so existing cluster resources are audited.',
      },
    ],
  }),
  defineLineChecker({
    id: 'falco-security-config',
    label: 'Falco runtime security config',
    target: { kind: 'names', names: FALCO_FILES },
    rules: [
      {
        rule: 'falco-rule-disabled',
        re: /^\s*enabled\s*:\s*false\b/iu,
        message:
          'Avoid globally disabling Falco runtime security rules; scope exceptions narrowly instead.',
      },
      {
        rule: 'falco-plaintext-webhook',
        re: /^\s*url\s*:\s*['"]?http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
        message: 'Use https:// for remote Falco alert webhook URLs.',
      },
      {
        rule: 'falco-insecure-tls',
        re: /^\s*(?:insecure|insecure_skip_verify)\s*:\s*true\b/iu,
        message:
          'Keep TLS verification enabled for Falco outputs and gRPC channels.',
      },
    ],
  }),
  defineLineChecker({
    id: 'trivy-grype-config',
    label: 'Trivy/Grype scanner config',
    target: { kind: 'names', names: SCANNER_FILES },
    rules: [
      {
        rule: 'scanner-zero-exit-code',
        re: /^\s*exit-code\s*:\s*0\b/u,
        message:
          'Set a non-zero exit-code in Trivy/Grype so critical vulnerabilities fail CI.',
      },
      {
        rule: 'scanner-skip-db-update',
        re: /^\s*(?:skip-db-update|skip-java-db-update|offline-scan)\s*:\s*true\b/iu,
        message:
          'Keep vulnerability database updates enabled in Trivy/Grype configs.',
      },
      {
        rule: 'scanner-insecure-registry',
        re: /^\s*insecure\s*:\s*true\b/iu,
        message: 'Do not enable insecure registry TLS bypass in Trivy/Grype.',
      },
      {
        rule: 'scanner-wildcard-trivyignore',
        re: /^\s*(?:CVE-\*|\*)\s*$/iu,
        message:
          'Do not suppress all vulnerabilities with wildcard entries in .trivyignore.',
      },
    ],
  }),
  defineLineChecker({
    id: 'gitleaks-trufflehog-config',
    label: 'Gitleaks/TruffleHog config',
    target: { kind: 'names', names: SECRET_SCANNER_FILES },
    rules: [
      {
        rule: 'secret-scanner-catch-all-allowlist',
        re: /['"](?:\.\*|\.\+|\*\*)['"]/u,
        message:
          'Avoid catch-all wildcard patterns (".*", ".+", "**") in secret scanner allowlists.',
      },
      {
        rule: 'secret-scanner-disabled-default',
        re: /^\s*useDefault\s*=\s*false\b/iu,
        message:
          'Keep useDefault = true in Gitleaks config so built-in secret detectors remain active.',
      },
      {
        rule: 'secret-scanner-no-verify',
        re: /^\s*no-verification\s*:\s*true\b/iu,
        message: 'Avoid disabling TruffleHog verification globally in config.',
      },
    ],
  }),
  defineLineChecker({
    id: 'oauth2-proxy-oidc-config',
    label: 'OAuth2 Proxy / OIDC config',
    target: { kind: 'names', names: OIDC_FILES },
    rules: [
      {
        rule: 'oauth2-proxy-cookie-insecure',
        re: /^\s*cookie_(?:secure|httponly)\s*=\s*false\b/iu,
        message:
          'Keep cookie_secure and cookie_httponly set to true in oauth2-proxy.cfg.',
      },
      {
        rule: 'oauth2-proxy-ssl-skip',
        re: /^\s*ssl_(?:upstream_)?insecure_skip_verify\s*=\s*true\b/iu,
        message:
          'Do not disable TLS certificate validation in oauth2-proxy.cfg.',
      },
      {
        rule: 'oauth2-proxy-wildcard-email',
        re: /^\s*email_domains\s*=\s*\[\s*['"]\*['"]\s*\]/u,
        message:
          'Restrict oauth2-proxy email_domains instead of allowing wildcard "*".',
      },
      {
        rule: 'oidc-plaintext-issuer',
        re: /\b(?:oidc_issuer_url|issuer)\b\s*[:=]\s*['"]?http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
        message: 'Use https:// for OIDC issuer URLs.',
      },
    ],
  }),
  defineLineChecker({
    id: 'apollo-mesh-config',
    label: 'Apollo Router / GraphQL Mesh config',
    target: { kind: 'names', names: APOLLO_MESH_FILES },
    rules: [
      {
        rule: 'apollo-introspection-enabled',
        re: /^\s*introspection\s*:\s*true\b/iu,
        message:
          'Disable GraphQL introspection in production Apollo Router/Mesh configs.',
      },
      {
        rule: 'apollo-sandbox-enabled',
        re: /^\s*(?:sandbox|playground)\s*:\s*true\b/iu,
        message:
          'Disable interactive GraphQL sandbox/playground in production router configs.',
      },
      {
        rule: 'apollo-cors-wildcard',
        re: /^\s*allow_any_origin\s*:\s*true\b/iu,
        message:
          'Avoid allow_any_origin: true in Apollo Router CORS configuration.',
      },
      {
        rule: 'apollo-plaintext-subgraph',
        re: /^\s*(?:routing_url|endpoint)\s*:\s*['"]?http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
        message:
          'Use https:// for remote GraphQL subgraph routing_url/endpoint.',
      },
    ],
  }),
  defineLineChecker({
    id: 'celery-temporal-config',
    label: 'Celery/Temporal worker config',
    target: { kind: 'names', names: WORKER_FILES },
    rules: [
      {
        rule: 'celery-pickle-serializer',
        re: /\b(?:accept_content|task_serializer|result_serializer)\b[^\n]*['"]pickle['"]/iu,
        message:
          'Never allow the pickle serializer in Celery configs (arbitrary code execution risk).',
      },
      {
        rule: 'celery-embedded-broker-creds',
        re: /\bbroker_url\s*=\s*['"](?:redis|amqp):\/\/[^:\s'"]+:[^@\s'"]+@(?!(?:localhost|127\.0\.0\.1))/iu,
        message:
          'Use TLS (rediss:// or amqps://) and env secrets for Celery broker_url.',
      },
      {
        rule: 'temporal-tls-host-verification-off',
        re: /^\s*(?:disableHostVerification\s*:\s*true|enableHostVerification\s*:\s*false)\b/iu,
        message:
          'Keep TLS host verification enabled in Temporal worker/server configs.',
      },
    ],
  }),
  defineLineChecker({
    id: 'nix-conf-security',
    label: 'Nix / devenv config',
    target: { kind: 'names', names: NIX_CONF_FILES },
    rules: [
      {
        rule: 'nix-sandbox-disabled',
        re: /^\s*sandbox\s*=\s*(?:false|relaxed)\b/iu,
        message:
          'Keep sandbox = true in nix.conf for reproducible, isolated builds.',
      },
      {
        rule: 'nix-require-sigs-disabled',
        re: /^\s*require-sigs\s*=\s*false\b/iu,
        message:
          'Keep require-sigs = true in nix.conf so unsigned binary caches are rejected.',
      },
      {
        rule: 'nix-plaintext-substituter',
        re: /\b(?:substituters|extra-substituters)\b[^\n]*http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
        message: 'Use https:// for Nix binary cache substituters.',
      },
    ],
  }),
  defineLineChecker({
    id: 'boundary-waypoint-config',
    label: 'HashiCorp Boundary/Waypoint config',
    target: { kind: 'names', names: BOUNDARY_WAYPOINT_FILES },
    commentStyle: 'hash-slash',
    rules: [
      {
        rule: 'boundary-tls-disabled',
        re: /^\s*tls_disable\s*=\s*true\b/iu,
        message:
          'Keep TLS enabled (tls_disable = false) on Boundary/Waypoint listeners.',
      },
      {
        rule: 'boundary-tls-skip-verify',
        re: /^\s*(?:tls_skip_verify|insecure)\s*=\s*true\b/iu,
        message: 'Keep TLS verification enabled in Boundary/Waypoint configs.',
      },
      {
        rule: 'boundary-hardcoded-kms-key',
        re: /^\s*key\s*=\s*"(?!env:\/\/)[A-Za-z0-9+/=]{16,}"/u,
        message:
          'Reference Boundary KMS AEAD keys via env:// or cloud KMS instead of inline literals.',
      },
      {
        rule: 'waypoint-plaintext-url',
        re: /^\s*url\s*=\s*"http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
        message: 'Use https:// for remote Waypoint server/runner URLs.',
      },
    ],
  }),
]
