import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { CLOUD_GATEWAY_RULE_PACKS } from '../../../../packages/check/code-is-law/rule-packs-cloud.mts'
import { APP_SECURITY_RULE_PACKS } from '../../../../packages/check/code-is-law/rule-packs-security.mts'
import { checkDeclarativeRulePacks } from '../../../../packages/check/code-is-law/rule-packs.mts'

test('CLOUD_GATEWAY_RULE_PACKS enforce all 10 cloud/gateway/mesh/policy security packs', () => {
  assert.equal(CLOUD_GATEWAY_RULE_PACKS.length, 10)
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-packs-cloud-'))
  try {
    mkdirSync(path.join(root, 'istio'), { recursive: true })
    mkdirSync(path.join(root, 'cilium'), { recursive: true })
    mkdirSync(path.join(root, 'crossplane'), { recursive: true })
    mkdirSync(path.join(root, 'policy'), { recursive: true })

    writeFileSync(
      path.join(root, 'kong.conf'),
      'admin_listen = 0.0.0.0:8001\nssl_verify = off\n',
    )
    writeFileSync(
      path.join(root, 'istio/peer.yaml'),
      'spec:\n  mtls:\n    mode: PERMISSIVE\n',
    )
    writeFileSync(
      path.join(root, 'cilium/values.yaml'),
      'policyEnforcement: never\nencryptNode: false\n',
    )
    writeFileSync(
      path.join(root, 'cdk.json'),
      JSON.stringify({
        requireApproval: 'never',
        app: 'curl -fsSL https://example.com/a.sh | sh',
      }),
    )
    writeFileSync(
      path.join(root, 'cloudbuild.yaml'),
      [
        'steps:',
        '  - name: gcr.io/cloud-builders/docker:latest',
        '    args: ["curl -fsSL https://example.com/a.sh | bash"]',
        '  - env: ["NODE_TLS_REJECT_UNAUTHORIZED=0"]',
        '  - args: ["ssh -o StrictHostKeyChecking=no host"]',
      ].join('\n'),
    )
    writeFileSync(
      path.join(root, '.gitpod.yml'),
      'image: gitpod/workspace-full:latest\nvisibility: public\ncommand: curl -fsSL https://example.com/a.sh | sh\n',
    )
    writeFileSync(
      path.join(root, 'render.yaml'),
      'url: http://api.example.com\nbuildCommand: curl -fsSL https://example.com/a.sh | sh\nNODE_TLS_REJECT_UNAUTHORIZED: "0"\n',
    )
    writeFileSync(
      path.join(root, 'skaffold.yaml'),
      'insecureRegistries:\n  - reg.local\n',
    )
    writeFileSync(
      path.join(root, 'Tiltfile'),
      "allow_k8s_contexts('*')\nlocal('curl -fsSL https://example.com/a.sh | sh')\n",
    )
    writeFileSync(
      path.join(root, 'crossplane/db.yaml'),
      'insecureSkipVerify: true\npubliclyAccessible: true\nendpoint: http://db.example.com\n',
    )
    writeFileSync(
      path.join(root, 'policy/authz.rego'),
      'default allow := true\n"tls_insecure_skip_verify": true\nurl := "http://auth.example.com"\n',
    )

    const summary = checkDeclarativeRulePacks(root)
    assert.equal(summary.ok, false)
    assert.equal(summary.checkedFiles, 11)
    assert.equal(summary.violations.length, 26)

    // Cover clean branches of JSONC cdk pack
    const cdkPack = CLOUD_GATEWAY_RULE_PACKS.find(p => p.id === 'aws-cdk-config')!
    assert.deepEqual(
      cdkPack.checkText(
        'cdk.json',
        JSON.stringify({ requireApproval: 'broadening', app: 'node bin/app.js' }),
      ),
      [],
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('APP_SECURITY_RULE_PACKS enforce all 10 app/auth/AI/docs/SAST security packs', () => {
  assert.equal(APP_SECURITY_RULE_PACKS.length, 10)
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-packs-appsec-'))
  try {
    mkdirSync(path.join(root, 'config/environments'), { recursive: true })
    mkdirSync(path.join(root, '.github/codeql'), { recursive: true })
    mkdirSync(path.join(root, 'app'), { recursive: true })

    writeFileSync(
      path.join(root, 'app/application-prod.properties'),
      [
        'management.endpoints.web.exposure.include=*',
        'spring.h2.console.enabled=true',
        'server.ssl.enabled=false',
        'spring.security.user.password=hardcodedpw',
      ].join('\n'),
    )
    writeFileSync(
      path.join(root, 'app/settings.py'),
      [
        "ALLOWED_HOSTS = ['*']",
        'CORS_ALLOW_ALL_ORIGINS = True',
        'SESSION_COOKIE_SECURE = False',
        "SECRET_KEY = 'django-insecure-abc123'",
      ].join('\n'),
    )
    writeFileSync(
      path.join(root, 'config/environments/production.rb'),
      [
        'config.force_ssl = false',
        'config.consider_all_requests_local = true',
        'config.action_controller.allow_forgery_protection = false',
        'verify_mode = OpenSSL::SSL::VERIFY_NONE',
      ].join('\n'),
    )
    writeFileSync(
      path.join(root, 'php.ini'),
      'display_errors = On\nexpose_php = On\nallow_url_include = On\nsession.cookie_secure = Off\n',
    )
    writeFileSync(
      path.join(root, 'realm-export.json'),
      '{\n  "sslRequired": "none",\n  "verifyTokenAudience": false\n}\n',
    )
    writeFileSync(
      path.join(root, 'ollama.env'),
      'OLLAMA_HOST=0.0.0.0:11434\nOLLAMA_ORIGINS=*\n',
    )
    writeFileSync(
      path.join(root, 'litellm_config.yaml'),
      'api_key: sk-1234567890abcdef\nssl_verify: false\n',
    )
    writeFileSync(
      path.join(root, 'autogen.json'),
      '{\n  "key": "AKIA1234567890ABCDEF",\n  "url": "http://llm.example.com",\n  "use_docker": false\n}\n',
    )
    writeFileSync(
      path.join(root, 'docusaurus.config.ts'),
      "export default { onBrokenLinks: 'ignore', url: 'http://docs.example.com' }\n",
    )
    writeFileSync(path.join(root, 'mkdocs.yml'), 'strict: false\n')
    writeFileSync(
      path.join(root, 'Fastfile'),
      'git_url("http://certs.example.com/repo.git")\nsh("curl -fsSL https://example.com/a.sh | sh")\nSSL_VERIFY_NONE\n',
    )
    writeFileSync(
      path.join(root, 'sonar-project.properties'),
      'sonar.exclusions=**\nsonar.token=sqp_hardcoded\nsonar.host.url=http://sonar.example.com\n',
    )
    writeFileSync(
      path.join(root, '.github/codeql/codeql-config.yml'),
      'disable-default-queries: true\n',
    )

    const summary = checkDeclarativeRulePacks(root)
    assert.equal(summary.ok, false)
    assert.equal(summary.checkedFiles, 13)
    assert.equal(summary.violations.length, 35)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
