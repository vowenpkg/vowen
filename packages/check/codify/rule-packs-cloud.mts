/**
 * @file Declarative rule packs (Cloud, Gateway, Mesh & Policy — Passes 1–10):
 *   Kong, Istio, Cilium, AWS CDK, GCP Cloud Build, Gitpod, Render/Railway,
 *   Skaffold/Tilt, Crossplane, and OPA/Rego.
 */

import { defineJsoncChecker, defineLineChecker } from './rule-engine.mts'
import type { DeclarativeChecker } from './rule-engine.mts'

const HTTP_REMOTE_RE = /\bhttp:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu
const CURL_PIPE_RE = /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u

export const CLOUD_GATEWAY_RULE_PACKS: readonly DeclarativeChecker[] = [
  defineLineChecker({
    id: 'kong-gateway',
    label: 'Kong Gateway config',
    target: {
      kind: 'names',
      names: new Set(['kong.yml', 'kong.yaml', 'kong.conf']),
    },
    rules: [
      {
        rule: 'kong-public-admin-api',
        re: /^admin_listen\s*=\s*0\.0\.0\.0:/iu,
        message: 'Bind Kong Admin API to 127.0.0.1 instead of 0.0.0.0.',
      },
      {
        rule: 'kong-tls-verify-disabled',
        re: /\b(?:ssl_verify|lua_ssl_verify_depth)\s*[:=]\s*(?:false|off|0)\b/iu,
        message: 'Keep upstream TLS verification enabled in Kong Gateway.',
      },
    ],
  }),
  defineLineChecker({
    id: 'istio-mesh',
    label: 'Istio mesh config',
    target: {
      kind: 'walk',
      dirs: ['istio'],
      match: name => name.endsWith('.yml') || name.endsWith('.yaml'),
    },
    rules: [
      {
        rule: 'istio-mtls-weakened',
        re: /\b(?:mode|tlsMode)\s*:\s*(?:DISABLE|PERMISSIVE)\b/u,
        message:
          'Enforce STRICT mTLS in Istio PeerAuthentication/DestinationRule manifests.',
      },
    ],
  }),
  defineLineChecker({
    id: 'cilium-network',
    label: 'Cilium network config',
    target: {
      kind: 'walk',
      dirs: ['cilium'],
      match: name => name.endsWith('.yml') || name.endsWith('.yaml'),
    },
    rules: [
      {
        rule: 'cilium-policy-enforcement-disabled',
        re: /\bpolicy[-_]?[Ee]nforcement\s*:\s*['"]?never['"]?\b/u,
        message: 'Do not set Cilium policyEnforcement: never.',
      },
      {
        rule: 'cilium-encryption-disabled',
        re: /\bencryptNode\s*:\s*false\b/u,
        message: 'Keep Cilium node encryption enabled (encryptNode: true).',
      },
    ],
  }),
  defineJsoncChecker({
    id: 'aws-cdk-config',
    label: 'AWS CDK config',
    target: { kind: 'exact', paths: ['cdk.json'] },
    invalidRule: 'invalid-cdk-json',
    rules: [
      {
        rule: 'cdk-approval-never',
        check: doc =>
          doc['requireApproval'] === 'never'
            ? 'Do not set requireApproval: "never" in cdk.json; review IAM/security diffs.'
            : undefined,
      },
      {
        rule: 'cdk-unsafe-app-command',
        check: doc =>
          typeof doc['app'] === 'string' &&
          (CURL_PIPE_RE.test(doc['app']) ||
            /\bNODE_TLS_REJECT_UNAUTHORIZED\s*=\s*0\b/u.test(doc['app']))
            ? 'Avoid curl|sh or TLS bypass in cdk.json "app" command.'
            : undefined,
      },
    ],
  }),
  defineLineChecker({
    id: 'gcp-cloudbuild',
    label: 'GCP Cloud Build',
    target: { kind: 'exact', paths: ['cloudbuild.yaml', 'cloudbuild.yml'] },
    matchRawLine: true,
    rules: [
      {
        rule: 'cloudbuild-latest-image',
        re: /^\s*(?:-\s*)?name\s*:\s*['"]?[^'"#\s]+:latest['"]?\s*(?:#.*)?$/u,
        message:
          'Pin Cloud Build step images to an explicit version tag or @sha256 digest.',
      },
      {
        rule: 'cloudbuild-curl-pipe-shell',
        re: CURL_PIPE_RE,
        message: 'Avoid piping curl/wget into a shell in Cloud Build steps.',
      },
      {
        rule: 'cloudbuild-tls-disabled',
        re: /\b(?:NODE_TLS_REJECT_UNAUTHORIZED\s*[:=]\s*['"]?0\b|curl\b[^\n]*(?:\s-k(?:\s|$)|\s--insecure\b))/iu,
        message: 'Do not disable TLS verification in Cloud Build.',
      },
      {
        rule: 'cloudbuild-ssh-mitm',
        re: /\bStrictHostKeyChecking\s*=\s*no\b/iu,
        message: 'Do not disable SSH host key checking in Cloud Build.',
      },
    ],
  }),
  defineLineChecker({
    id: 'gitpod-config',
    label: 'Gitpod config',
    target: { kind: 'exact', paths: ['.gitpod.yml'] },
    rules: [
      {
        rule: 'gitpod-latest-image',
        re: /^image\s*:\s*['"]?[^'"#\s]+:latest['"]?\s*$/u,
        message: 'Pin .gitpod.yml image to an explicit version tag or digest.',
      },
      {
        rule: 'gitpod-public-port',
        re: /^visibility\s*:\s*public\b/iu,
        message:
          'Keep .gitpod.yml workspace ports private (visibility: private).',
      },
      {
        rule: 'gitpod-curl-pipe-shell',
        re: CURL_PIPE_RE,
        message: 'Avoid piping curl/wget into a shell in .gitpod.yml tasks.',
      },
    ],
  }),
  defineLineChecker({
    id: 'render-railway',
    label: 'Render/Railway config',
    target: {
      kind: 'exact',
      paths: ['render.yaml', 'railway.toml', 'railway.json'],
    },
    rules: [
      {
        rule: 'paas-plaintext-http',
        re: HTTP_REMOTE_RE,
        message: 'Use https:// for remote URLs in Render/Railway config.',
      },
      {
        rule: 'paas-curl-pipe-shell',
        re: CURL_PIPE_RE,
        message:
          'Avoid piping curl/wget into a shell in Render/Railway build commands.',
      },
      {
        rule: 'paas-tls-disabled',
        re: /\bNODE_TLS_REJECT_UNAUTHORIZED\s*[:=]\s*['"]?0['"]?\b/u,
        message:
          'Do not set NODE_TLS_REJECT_UNAUTHORIZED=0 in Render/Railway config.',
      },
    ],
  }),
  defineLineChecker({
    id: 'skaffold-tilt',
    label: 'Skaffold/Tilt config',
    target: {
      kind: 'exact',
      paths: ['skaffold.yaml', 'skaffold.yml', 'Tiltfile'],
    },
    rules: [
      {
        rule: 'skaffold-insecure-registry',
        re: /^insecureRegistries\s*:/u,
        message:
          'Avoid insecureRegistries in Skaffold; use TLS-verified container registries.',
      },
      {
        rule: 'tilt-wildcard-k8s-context',
        re: /\ballow_k8s_contexts\s*\(\s*['"]\*['"]\s*\)/u,
        message:
          'Restrict allow_k8s_contexts(...) in Tiltfile to explicit dev contexts.',
      },
      {
        rule: 'skaffold-tilt-curl-pipe-shell',
        re: CURL_PIPE_RE,
        message: 'Avoid piping curl/wget into a shell in Skaffold/Tiltfile.',
      },
    ],
  }),
  defineLineChecker({
    id: 'crossplane-config',
    label: 'Crossplane manifest',
    target: {
      kind: 'walk',
      dirs: ['crossplane'],
      match: name => name.endsWith('.yml') || name.endsWith('.yaml'),
    },
    rules: [
      {
        rule: 'crossplane-tls-skip-verify',
        re: /\binsecureSkipVerify\s*:\s*true\b/u,
        message: 'Do not set insecureSkipVerify: true in Crossplane manifests.',
      },
      {
        rule: 'crossplane-publicly-accessible',
        re: /\bpubliclyAccessible\s*:\s*true\b/u,
        message:
          'Keep Crossplane managed databases private (publiclyAccessible: false).',
      },
      {
        rule: 'crossplane-plaintext-http',
        re: HTTP_REMOTE_RE,
        message: 'Use https:// for remote endpoints in Crossplane manifests.',
      },
    ],
  }),
  defineLineChecker({
    id: 'opa-rego-policy',
    label: 'OPA Rego policy',
    target: { kind: 'exts', exts: ['.rego'] },
    rules: [
      {
        rule: 'rego-fail-open-default-allow',
        re: /^default\s+allow\s*:?=\s*true\b/u,
        message: 'OPA/Rego policies must fail closed (default allow := false).',
      },
      {
        rule: 'rego-tls-skip-verify',
        re: /"tls_insecure_skip_verify"\s*:\s*true\b/u,
        message:
          'Do not set tls_insecure_skip_verify: true in Rego http.send calls.',
      },
      {
        rule: 'rego-plaintext-http',
        re: HTTP_REMOTE_RE,
        message: 'Use https:// in Rego http.send requests.',
      },
    ],
  }),
]
