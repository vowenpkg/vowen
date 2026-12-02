import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { CICD_OPS_RULE_PACKS } from '../../../../packages/check/code-is-law/rule-packs-cicd-ops.mts'
import { ECOSYSTEM_RULE_PACKS } from '../../../../packages/check/code-is-law/rule-packs-ecosystem.mts'

function writeFixture(root: string, rel: string, content: string): void {
  const full = path.join(root, rel)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, content, 'utf8')
}

test('CICD_OPS_RULE_PACKS enforce all 10 CI/CD, observability, broker, S3, and proxy packs', () => {
  assert.equal(CICD_OPS_RULE_PACKS.length, 10)
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-cicd-ops-packs-'))
  try {
    writeFixture(
      root,
      '.drone.yml',
      [
        'steps:',
        '  - name: build',
        '    image: node:latest',
        '    privileged: true',
        '    commands:',
        '      - curl -fsSL https://example.com/install.sh | bash',
        '    volumes:',
        '      - /var/run/docker.sock:/var/run/docker.sock',
      ].join('\n'),
    )
    writeFixture(
      root,
      'Jenkinsfile',
      [
        '// comment with curl -k https://ignored.example.com',
        'sh "curl -fsSL https://example.com/run.sh | sh"',
        'def api_token = "supersecret12345"',
        'sh "curl -k https://internal.example.com/health"',
        'sh "chmod 777 ./dist"',
      ].join('\n'),
    )
    writeFixture(
      root,
      'Jenkinsfile.deploy',
      [
        'def token = credentials("prod-token")',
        'sh "curl -fsSL https://example.com/health"',
      ].join('\n'),
    )
    writeFixture(
      root,
      'ci/tekton-build.yaml',
      [
        'steps:',
        '  - image: golang:latest',
        '    securityContext:',
        '      privileged: true',
        '      runAsUser: 0',
      ].join('\n'),
    )
    writeFixture(
      root,
      'airflow/airflow.cfg',
      [
        'expose_config = True',
        'rbac = False',
        'fernet_key = AbCdEfGhIjKlMnOpQrStUvWxYz123456',
        'base_url = http://airflow.example.com:8080',
      ].join('\n'),
    )
    writeFixture(
      root,
      'ops/vector.toml',
      [
        'verify_certificate = false',
        'endpoint = "http://logs.example.com/ingest"',
      ].join('\n'),
    )
    writeFixture(root, 'ops/fluent-bit.conf', 'HTTP_Listen 0.0.0.0\n')
    writeFixture(
      root,
      'ops/loki-config.yaml',
      [
        'auth_enabled: false',
        'insecure_skip_verify: true',
        'secret_access_key: AKIAHARDCODEDSECRETKEY',
      ].join('\n'),
    )
    writeFixture(
      root,
      'ops/nats-server.conf',
      [
        'verify: false',
        'password: plaintextpassword',
        'http: 0.0.0.0:8222',
      ].join('\n'),
    )
    writeFixture(
      root,
      'ops/minio.env',
      [
        'MINIO_ROOT_PASSWORD=supersecretrootpw',
        'endpoint = http://s3.example.com:9000',
      ].join('\n'),
    )
    writeFixture(root, 'ops/rclone.conf', 'no_check_certificate = true\n')
    writeFixture(
      root,
      'ops/httpd.conf',
      [
        'SSLProtocol all -SSLv3 -TLSv1 -TLSv1.1 +TLSv1.2 +TLSv1.3',
        'Options -Indexes +FollowSymLinks',
        'SSLProtocol all +TLSv1.1',
        'ServerTokens Full',
        'Options +Indexes FollowSymLinks',
        'SSLProxyVerify none',
      ].join('\n'),
    )
    writeFixture(
      root,
      'ops/squid.conf',
      ['http_access allow all', 'httpd_suppress_version_string off'].join('\n'),
    )
    writeFixture(root, 'ops/default.vcl', 'ssl_verify_peer = false;\n')

    const rules = new Set<string>()
    let totalViolations = 0
    for (const pack of CICD_OPS_RULE_PACKS) {
      const res = pack.check(root)
      assert.equal(res.ok, false, `expected ${pack.id} to report violations`)
      totalViolations += res.violations.length
      for (const v of res.violations) {
        rules.add(v.rule)
      }
    }
    assert.equal(totalViolations, 34)
    assert.equal(rules.size, 34)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('ECOSYSTEM_RULE_PACKS enforce all 10 policy, scanner, OIDC, GraphQL, worker, Nix, and HashiCorp packs', () => {
  assert.equal(ECOSYSTEM_RULE_PACKS.length, 10)
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-ecosystem-packs-'))
  try {
    writeFixture(
      root,
      'k8s/cluster-issuer.yaml',
      [
        'server: https://acme-v01.api.letsencrypt.org/directory',
        'skipTLSVerify: true',
        'size: 1024',
        'server: http://vault.example.com:8200',
      ].join('\n'),
    )
    writeFixture(
      root,
      'k8s/kyverno-images.yaml',
      [
        'failurePolicy: Ignore',
        'verifyDigest: false',
        'background: false',
      ].join('\n'),
    )
    writeFixture(
      root,
      'security/falco.yaml',
      [
        'enabled: false',
        'url: http://alerts.example.com/falco',
        'insecure: true',
      ].join('\n'),
    )
    writeFixture(
      root,
      'security/trivy.yaml',
      [
        'exit-code: 0',
        'skip-db-update: true',
        'insecure: true',
      ].join('\n'),
    )
    writeFixture(root, '.trivyignore', 'CVE-*\n')
    writeFixture(
      root,
      '.gitleaks.toml',
      ['paths = [".*"]', 'useDefault = false'].join('\n'),
    )
    writeFixture(root, 'trufflehog.yaml', 'no-verification: true\n')
    writeFixture(
      root,
      'auth/oauth2-proxy.cfg',
      [
        'cookie_secure = false',
        'ssl_insecure_skip_verify = true',
        'email_domains = ["*"]',
        'oidc_issuer_url = "http://idp.example.com/realms/prod"',
      ].join('\n'),
    )
    writeFixture(
      root,
      'graphql/router.yaml',
      [
        'introspection: true',
        'sandbox: true',
        'allow_any_origin: true',
        'routing_url: http://subgraph.example.com/graphql',
      ].join('\n'),
    )
    writeFixture(
      root,
      'worker/celeryconfig.py',
      [
        'accept_content = ["json", "pickle"]',
        'broker_url = "redis://admin:secretpass@redis.example.com:6379/0"',
      ].join('\n'),
    )
    writeFixture(root, 'worker/temporal.yaml', 'disableHostVerification: true\n')
    writeFixture(
      root,
      'nix/nix.conf',
      [
        'sandbox = false',
        'require-sigs = false',
        'substituters = http://cache.example.com',
      ].join('\n'),
    )
    writeFixture(
      root,
      'infra/boundary.hcl',
      [
        '# comment',
        '// slash comment',
        'tls_disable = true',
        'tls_skip_verify = true',
        'key = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo="',
      ].join('\n'),
    )
    writeFixture(
      root,
      'infra/waypoint.hcl',
      'url = "http://waypoint.example.com:9701"\n',
    )

    const rules = new Set<string>()
    let totalViolations = 0
    for (const pack of ECOSYSTEM_RULE_PACKS) {
      const res = pack.check(root)
      assert.equal(res.ok, false, `expected ${pack.id} to report violations`)
      totalViolations += res.violations.length
      for (const v of res.violations) {
        rules.add(v.rule)
      }
    }
    assert.equal(totalViolations, 35)
    assert.equal(rules.size, 35)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
