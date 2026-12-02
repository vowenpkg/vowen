/**
 * @file Declarative rule packs for CI/CD pipelines, telemetry/log shippers,
 *   message brokers, object storage, and HTTP/cache proxies (10 packs).
 */

import { defineLineChecker } from './rule-engine.mts'
import type { DeclarativeChecker } from './rule-engine.mts'

const CURL_PIPE_RE = /\b(?:curl|wget)\b[^|\n]*\|\s*(?:ba|z|da)?sh\b/iu
const DRONE_FILES = new Set([
  '.drone.yml',
  '.drone.yaml',
  '.woodpecker.yml',
  '.woodpecker.yaml',
])
const AIRFLOW_FILES = new Set(['airflow.cfg', 'airflow_local_settings.py'])
const LOG_AGENT_FILES = new Set([
  'vector.toml',
  'vector.yaml',
  'vector.yml',
  'fluent-bit.conf',
  'fluent-bit.yaml',
])
const LOKI_TEMPO_FILES = new Set([
  'loki.yaml',
  'loki-config.yaml',
  'loki-config.yml',
  'tempo.yaml',
  'tempo-config.yaml',
  'mimir.yaml',
])
const NATS_FILES = new Set(['nats-server.conf', 'nats.conf'])
const S3_FILES = new Set([
  'minio.env',
  'minio.conf',
  'rclone.conf',
  '.s3cfg',
  's3cfg',
])
const APACHE_FILES = new Set([
  'httpd.conf',
  'apache2.conf',
  'vhost.conf',
  'vhosts.conf',
])
const PROXY_CACHE_FILES = new Set(['default.vcl', 'varnish.vcl', 'squid.conf'])

export const CICD_OPS_RULE_PACKS: readonly DeclarativeChecker[] = [
  defineLineChecker({
    id: 'drone-woodpecker-ci',
    label: 'Drone/Woodpecker CI config',
    target: { kind: 'names', names: DRONE_FILES },
    rules: [
      {
        rule: 'drone-privileged-step',
        re: /^\s*privileged\s*:\s*true\b/iu,
        message: 'Avoid privileged: true in Drone/Woodpecker CI steps.',
      },
      {
        rule: 'drone-floating-image',
        re: /^\s*image\s*:\s*['"]?[^\s'"]+:latest\b/iu,
        message:
          'Pin Drone/Woodpecker step images to immutable tags or digests instead of :latest.',
      },
      {
        rule: 'drone-curl-pipe-shell',
        re: CURL_PIPE_RE,
        message: 'Do not pipe curl/wget into a shell inside CI pipeline steps.',
      },
      {
        rule: 'drone-host-docker-sock',
        re: /\/var\/run\/docker\.sock\b/u,
        message:
          'Avoid mounting /var/run/docker.sock into Drone/Woodpecker CI containers.',
      },
    ],
  }),
  defineLineChecker({
    id: 'jenkinsfile-config',
    label: 'Jenkinsfile',
    target: {
      kind: 'walk',
      match: name => name === 'Jenkinsfile' || name.startsWith('Jenkinsfile.'),
    },
    commentStyle: 'slash',
    rules: [
      {
        rule: 'jenkins-curl-pipe-shell',
        re: CURL_PIPE_RE,
        message: 'Avoid piping curl/wget into a shell in Jenkinsfile stages.',
      },
      {
        rule: 'jenkins-hardcoded-credentials',
        re: /\b(?:password|secret|api_?token)\s*[:=]\s*['"](?!\$)[A-Za-z0-9._/+=-]{8,}['"]/iu,
        message:
          'Use Jenkins credentials(...) bindings instead of hardcoded secrets in Jenkinsfile.',
      },
      {
        rule: 'jenkins-insecure-curl',
        re: /\bcurl\b[^\n]*(?:\s-k\b|--insecure\b)/u,
        message: 'Do not pass -k/--insecure to curl in Jenkinsfile steps.',
      },
      {
        rule: 'jenkins-world-writable-chmod',
        re: /\bchmod\s+(?:-R\s+)?0?777\b/u,
        message:
          'Avoid world-writable chmod 777 permissions in Jenkinsfile steps.',
      },
    ],
  }),
  defineLineChecker({
    id: 'tekton-pipeline',
    label: 'Tekton pipeline',
    target: {
      kind: 'exts',
      exts: ['.yml', '.yaml'],
      filter: name => /^(?:tekton|pipelinerun|taskrun).*\.ya?ml$/iu.test(name),
    },
    rules: [
      {
        rule: 'tekton-privileged-container',
        re: /^\s*privileged\s*:\s*true\b/iu,
        message: 'Avoid privileged: true in Tekton task securityContext.',
      },
      {
        rule: 'tekton-floating-image',
        re: /^\s*-?\s*image\s*:\s*['"]?[^\s'"]+:latest\b/iu,
        message:
          'Pin Tekton step images by digest or immutable tag instead of :latest.',
      },
      {
        rule: 'tekton-root-user',
        re: /^\s*(?:runAsUser\s*:\s*0\b|runAsNonRoot\s*:\s*false\b)/u,
        message: 'Run Tekton task containers as non-root (runAsNonRoot: true).',
      },
    ],
  }),
  defineLineChecker({
    id: 'airflow-dag-config',
    label: 'Apache Airflow config',
    target: { kind: 'names', names: AIRFLOW_FILES },
    rules: [
      {
        rule: 'airflow-expose-config',
        re: /^\s*expose_config\s*=\s*True\b/iu,
        message:
          'Set expose_config = False in airflow.cfg to avoid leaking secrets via UI/API.',
      },
      {
        rule: 'airflow-weak-auth',
        re: /^\s*(?:rbac\s*=\s*False|auth_backends\s*=\s*.*default_auth)\b/iu,
        message: 'Enable RBAC and authenticated backends in airflow.cfg.',
      },
      {
        rule: 'airflow-hardcoded-fernet-key',
        re: /^\s*(?:fernet_key|secret_key)\s*=\s*(?!\$|\{)[A-Za-z0-9._/+=-]{16,}/iu,
        message:
          'Provide Airflow fernet_key/secret_key via environment variables or a secrets backend.',
      },
      {
        rule: 'airflow-plaintext-webserver',
        re: /^\s*base_url\s*=\s*http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
        message: 'Use https:// for non-local Airflow webserver base_url.',
      },
    ],
  }),
  defineLineChecker({
    id: 'vector-fluentbit-config',
    label: 'Vector/Fluent Bit config',
    target: { kind: 'names', names: LOG_AGENT_FILES },
    rules: [
      {
        rule: 'log-agent-tls-disabled',
        re: /\b(?:verify_certificate\s*[:=]\s*false|verify_hostname\s*[:=]\s*false|tls\.verify\s+off)\b/iu,
        message:
          'Keep TLS certificate and hostname verification enabled in Vector/Fluent Bit.',
      },
      {
        rule: 'log-agent-plaintext-sink',
        re: /\b(?:endpoint|uri|url)\s*[:=]\s*['"]?http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
        message:
          'Use https:// for remote Vector/Fluent Bit log sink endpoints.',
      },
      {
        rule: 'log-agent-wildcard-bind',
        re: /\b(?:HTTP_Listen\s+0\.0\.0\.0|address\s*[:=]\s*['"]0\.0\.0\.0:\d+['"])/iu,
        message:
          'Bind Vector/Fluent Bit management APIs to loopback rather than 0.0.0.0.',
      },
    ],
  }),
  defineLineChecker({
    id: 'loki-tempo-config',
    label: 'Grafana Loki/Tempo/Mimir config',
    target: { kind: 'names', names: LOKI_TEMPO_FILES },
    rules: [
      {
        rule: 'grafana-stack-auth-disabled',
        re: /^\s*auth_enabled\s*:\s*false\b/iu,
        message:
          'Keep auth_enabled: true in multi-tenant Loki/Tempo/Mimir configs.',
      },
      {
        rule: 'grafana-stack-insecure-storage',
        re: /^\s*(?:insecure|insecure_skip_verify)\s*:\s*true\b/iu,
        message:
          'Keep TLS verification enabled for Loki/Tempo/Mimir storage and gRPC links.',
      },
      {
        rule: 'grafana-stack-inline-secret',
        re: /^\s*(?:secret_access_key|access_key_id)\s*:\s*['"]?(?!\$)[A-Za-z0-9._/+=-]{12,}/iu,
        message:
          'Inject object storage credentials via environment or workload identity instead of inline YAML.',
      },
    ],
  }),
  defineLineChecker({
    id: 'nats-config',
    label: 'NATS Server config',
    target: { kind: 'names', names: NATS_FILES },
    rules: [
      {
        rule: 'nats-no-tls-verify',
        re: /^\s*(?:verify\s*:\s*false|insecure\s*:\s*true)\b/iu,
        message:
          'Keep TLS client/peer verification enabled in nats-server.conf.',
      },
      {
        rule: 'nats-plaintext-password',
        re: /^\s*(?:password|token)\s*:\s*['"]?(?!\$)[A-Za-z0-9._/+=-]{8,}/iu,
        message:
          'Use bcrypt hashes or environment variables instead of plaintext NATS passwords/tokens.',
      },
      {
        rule: 'nats-monitor-wildcard',
        re: /^\s*http\s*:\s*['"]?0\.0\.0\.0:\d+/iu,
        message: 'Bind NATS HTTP monitoring to 127.0.0.1 instead of 0.0.0.0.',
      },
    ],
  }),
  defineLineChecker({
    id: 'minio-s3-config',
    label: 'MinIO/S3 client config',
    target: { kind: 'names', names: S3_FILES },
    rules: [
      {
        rule: 's3-hardcoded-root-creds',
        re: /^\s*(?:MINIO_ROOT_PASSWORD|secret_access_key|secret_key)\s*=\s*(?!\$|\{)[A-Za-z0-9._/+=-]{8,}/iu,
        message:
          'Do not hardcode MinIO/S3 root passwords or secret access keys in config files.',
      },
      {
        rule: 's3-plaintext-endpoint',
        re: /^\s*(?:use_https\s*=\s*False|endpoint\s*=\s*http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\])))/iu,
        message: 'Use HTTPS endpoints for MinIO/S3 connections.',
      },
      {
        rule: 's3-skip-cert-check',
        re: /^\s*(?:check_ssl_certificate\s*=\s*False|no_check_certificate\s*=\s*true)\b/iu,
        message:
          'Keep SSL certificate verification enabled for S3/rclone configs.',
      },
    ],
  }),
  defineLineChecker({
    id: 'apache-httpd-config',
    label: 'Apache HTTPd config',
    target: { kind: 'names', names: APACHE_FILES },
    rules: [
      {
        rule: 'apache-weak-tls-protocol',
        re: /^\s*SSLProtocol\b[^\n]*(?:\s\+?(?:SSLv2|SSLv3|TLSv1(?:\.0|\.1)?)(?!\.\d)\b)/iu,
        message:
          'Disable legacy SSLv2/SSLv3/TLSv1.0/TLSv1.1 protocols in Apache SSLProtocol.',
      },
      {
        rule: 'apache-server-tokens-full',
        re: /^\s*(?:ServerTokens\s+(?:Full|OS)|ServerSignature\s+On)\b/iu,
        message:
          'Set ServerTokens Prod and ServerSignature Off in Apache config.',
      },
      {
        rule: 'apache-directory-indexes',
        re: /^\s*Options\b[^\n]*\s\+?Indexes\b/iu,
        message:
          'Disable directory listing (-Indexes) in Apache Options directives.',
      },
      {
        rule: 'apache-proxy-ssl-unverified',
        re: /^\s*(?:SSLProxyVerify\s+none|SSLProxyCheckPeer(?:CN|Name)\s+off)\b/iu,
        message:
          'Keep SSLProxyVerify and peer hostname checks enabled for Apache reverse proxies.',
      },
    ],
  }),
  defineLineChecker({
    id: 'varnish-squid-config',
    label: 'Varnish/Squid proxy config',
    target: { kind: 'names', names: PROXY_CACHE_FILES },
    rules: [
      {
        rule: 'squid-allow-all',
        re: /^\s*http_access\s+allow\s+all\b/iu,
        message:
          'Never configure Squid as an open proxy with "http_access allow all".',
      },
      {
        rule: 'varnish-ssl-verify-off',
        re: /\bssl_verify_peer\s*=\s*false\b/iu,
        message: 'Keep ssl_verify_peer enabled for Varnish TLS backends.',
      },
      {
        rule: 'squid-expose-version',
        re: /^\s*httpd_suppress_version_string\s+off\b/iu,
        message: 'Enable httpd_suppress_version_string on in squid.conf.',
      },
    ],
  }),
]
