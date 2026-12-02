import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  defineJsoncChecker,
  defineLineChecker,
  discoverTargetFiles,
} from '../../../../packages/check/code-is-law/rule-engine.mts'
import {
  DECLARATIVE_RULE_PACKS,
  checkDeclarativeRulePacks,
  runCheckRulePacksCli,
} from '../../../../packages/check/code-is-law/rule-packs.mts'

test('defineLineChecker and defineJsoncChecker cover exact, root-match, walk, comment styles, and CLI modes', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-rule-engine-'))
  try {
    const slashChecker = defineLineChecker({
      id: 'demo-slash',
      label: 'Demo slash',
      target: { kind: 'root-match', pattern: /^demo\.ts$/u },
      commentStyle: 'slash',
      rules: [{ rule: 'no-bad', re: /\bBAD\b/u, message: 'No BAD allowed.' }],
    })
    const xmlChecker = defineLineChecker({
      id: 'demo-xml',
      label: 'Demo xml',
      target: { kind: 'walk', match: n => n.endsWith('.xml'), dirs: ['sub', 'missing'] },
      commentStyle: 'xml',
      rules: [{ rule: 'no-xml-bad', re: /<bad\/>/u, message: 'No bad tag.' }],
    })
    const noneChecker = defineLineChecker({
      id: 'demo-none',
      label: 'Demo none',
      target: { kind: 'exact', paths: ['plain.txt'] },
      commentStyle: 'none',
      rules: [{ rule: 'no-foo', re: /FOO/u, message: 'No FOO.' }],
    })
    const jsonChecker = defineJsoncChecker({
      id: 'demo-json',
      label: 'Demo json',
      target: { kind: 'exact', paths: ['cfg.jsonc'] },
      invalidRule: 'invalid-cfg',
      rules: [
        {
          rule: 'no-insecure',
          check: doc => (doc['insecure'] === true ? 'Insecure enabled.' : undefined),
        },
      ],
    })

    assert.deepEqual(slashChecker.checkText('demo.ts', '// BAD\n/* BAD */\n* BAD\n\nconst ok = 1\n'), [])
    assert.deepEqual(xmlChecker.checkText('a.xml', '<!-- <bad/> -->\n<ok/>\n'), [])
    assert.deepEqual(noneChecker.checkText('plain.txt', '# FOO\n').map(v => v.rule), ['no-foo'])
    assert.deepEqual(jsonChecker.checkText('cfg.jsonc', '{bad').map(v => v.rule), ['invalid-cfg'])
    assert.deepEqual(jsonChecker.checkText('cfg.jsonc', '[]').map(v => v.rule), ['invalid-cfg'])
    assert.deepEqual(
      jsonChecker.checkText('cfg.jsonc', '{ /* ok */ "insecure": false, }'),
      [],
    )

    mkdirSync(path.join(root, 'sub'), { recursive: true })
    writeFileSync(path.join(root, 'demo.ts'), 'const BAD = 1\n')
    writeFileSync(path.join(root, 'sub/a.xml'), '<bad/>\n')
    writeFileSync(path.join(root, 'cfg.jsonc'), '{ "insecure": true }\n')

    assert.equal(slashChecker.runCli([], root), 1)
    assert.equal(xmlChecker.runCli(['--json'], root), 1)
    assert.equal(jsonChecker.runCli([], root), 1)
    assert.equal(noneChecker.runCli([], root), 0)
    assert.deepEqual(discoverTargetFiles(root, { kind: 'root-match', pattern: /^demo\.ts$/u }), ['demo.ts'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('DECLARATIVE_RULE_PACKS enforce all 90 config packs and pass live Vowen repo', () => {
  assert.equal(DECLARATIVE_RULE_PACKS.length, 90)
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-rule-packs-'))
  try {
    assert.equal(runCheckRulePacksCli([], root), 0)
    assert.equal(runCheckRulePacksCli(['--json'], root), 0)

    mkdirSync(path.join(root, 'infra'), { recursive: true })
    writeFileSync(
      path.join(root, 'infra/sshd_config'),
      '# ok\nPermitRootLogin yes\nPasswordAuthentication yes\nPermitEmptyPasswords yes\nStrictHostKeyChecking no\n',
    )
    writeFileSync(
      path.join(root, 'infra/redis.conf'),
      'protected-mode no\nbind 0.0.0.0\ntls-auth-clients no\n',
    )
    writeFileSync(
      path.join(root, 'infra/postgresql.conf'),
      'ssl = off\n',
    )
    writeFileSync(
      path.join(root, 'infra/pg_hba.conf'),
      'host all all 0.0.0.0/0 trust\n',
    )
    writeFileSync(
      path.join(root, 'infra/otel-collector.yaml'),
      'insecure: true\nendpoint: http://otel.example.com\n',
    )
    writeFileSync(
      path.join(root, '.sops.yaml'),
      'unencrypted_regex: .*\nurl: http://kms.example.com\n',
    )
    writeFileSync(
      path.join(root, 'profiles.yml'),
      'sslmode: disable\npassword: raw-secret\n',
    )
    writeFileSync(
      path.join(root, 'infra/traefik.yml'),
      'insecure: true\ninsecureSkipVerify: true\nminVersion: VersionTLS10\n',
    )
    writeFileSync(
      path.join(root, 'infra/envoy.yaml'),
      'minimum_protocol_version: TLSv1_1\naddress: 0.0.0.0\n',
    )
    writeFileSync(
      path.join(root, '.sentryclirc'),
      'token=hardcodedtoken\nurl=http://sentry.example.com\n',
    )
    writeFileSync(
      path.join(root, 'infra/datadog.yaml'),
      'api_key: 0123456789abcdef0123456789abcdef\nskip_ssl_validation: true\ndd_url: http://dd.example.com\n',
    )

    const summary = checkDeclarativeRulePacks(root)
    assert.equal(summary.ok, false)
    assert.equal(summary.checkedFiles, 11)
    assert.equal(summary.violations.length, 25)
    assert.equal(runCheckRulePacksCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkDeclarativeRulePacks().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/rule-packs.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
