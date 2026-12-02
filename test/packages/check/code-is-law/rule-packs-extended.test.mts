import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { DATA_INFRA_RULE_PACKS } from '../../../../packages/check/code-is-law/rule-packs-data.mts'
import { PLATFORM_RULE_PACKS } from '../../../../packages/check/code-is-law/rule-packs-platform.mts'
import { checkDeclarativeRulePacks } from '../../../../packages/check/code-is-law/rule-packs.mts'

test('DATA_INFRA_RULE_PACKS enforce all 10 database/broker/mesh security packs', () => {
  assert.equal(DATA_INFRA_RULE_PACKS.length, 10)
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-packs-data-'))
  try {
    mkdirSync(path.join(root, 'infra'), { recursive: true })
    writeFileSync(
      path.join(root, 'infra/mongod.conf'),
      'authorization: disabled\nbindIp: 0.0.0.0\nmode: disabled\n',
    )
    writeFileSync(
      path.join(root, 'infra/my.cnf'),
      'skip-grant-tables\nbind-address = 0.0.0.0\nrequire_secure_transport = OFF\nlocal_infile = 1\n',
    )
    writeFileSync(
      path.join(root, 'infra/server.properties'),
      'allow.everyone.if.no.acl.found=true\nlisteners=PLAINTEXT://0.0.0.0:9092\nssl.endpoint.identification.algorithm=\n',
    )
    writeFileSync(
      path.join(root, 'infra/rabbitmq.conf'),
      'loopback_users.guest = false\nssl_options.verify = verify_none\ndefault_pass = guest\n',
    )
    writeFileSync(
      path.join(root, 'infra/elasticsearch.yml'),
      'xpack.security.enabled: false\nhttp.cors.allow-origin: "*"\nnetwork.host: 0.0.0.0\n',
    )
    writeFileSync(
      path.join(root, 'infra/clickhouse-server.xml'),
      '<password></password>\n<verificationMode>none</verificationMode>\n',
    )
    writeFileSync(
      path.join(root, 'infra/grafana.ini'),
      'cookie_secure = false\ndisable_sanitize_html = true\norg_role = Admin\n',
    )
    writeFileSync(
      path.join(root, 'infra/vault.hcl'),
      'tls_disable = true\ndisable_mlock = true\nraw_storage_endpoint = true\n',
    )
    writeFileSync(
      path.join(root, 'infra/consul.hcl'),
      'verify_incoming = false\ndefault_policy = "allow"\nenable_script_checks = true\n',
    )
    writeFileSync(
      path.join(root, 'infra/etcd.yaml'),
      'auto-tls: true\nclient-cert-auth: false\nlisten-client-urls: http://0.0.0.0:2379\n',
    )

    const summary = checkDeclarativeRulePacks(root)
    assert.equal(summary.ok, false)
    assert.equal(summary.checkedFiles, 10)
    assert.equal(summary.violations.length, 30)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('PLATFORM_RULE_PACKS enforce all 10 mobile/desktop/BaaS/ORM/VPN security packs', () => {
  assert.equal(PLATFORM_RULE_PACKS.length, 10)
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-packs-platform-'))
  try {
    mkdirSync(path.join(root, 'mobile'), { recursive: true })
    mkdirSync(path.join(root, 'supabase'), { recursive: true })
    mkdirSync(path.join(root, 'prisma'), { recursive: true })
    mkdirSync(path.join(root, 'vpn'), { recursive: true })

    writeFileSync(
      path.join(root, 'mobile/AndroidManifest.xml'),
      '<application android:debuggable="true" android:allowBackup="true" android:usesCleartextTraffic="true" />\n',
    )
    writeFileSync(
      path.join(root, 'mobile/Info.plist'),
      '<key>NSAllowsArbitraryLoads</key>\n<key>NSExceptionAllowsInsecureHTTPLoads</key>\n',
    )
    writeFileSync(
      path.join(root, 'mobile/tauri.conf.json'),
      JSON.stringify({
        tauri: { security: { csp: null }, allowlist: { all: true } },
      }),
    )
    writeFileSync(
      path.join(root, 'mobile/capacitor.config.json'),
      JSON.stringify({ server: { cleartext: true } }),
    )
    writeFileSync(
      path.join(root, 'firestore.rules'),
      'allow read, write: if true;\n',
    )
    writeFileSync(
      path.join(root, 'database.rules.json'),
      '{\n  "rules": {\n    ".read": true,\n    ".write": true\n  }\n}\n',
    )
    writeFileSync(
      path.join(root, 'supabase/config.toml'),
      'enable_anonymous_sign_ins = true\ndouble_confirm_changes = false\njwt_secret = "hardcoded-jwt-secret"\n',
    )
    writeFileSync(
      path.join(root, 'prisma/schema.prisma'),
      'url = "postgresql://user:pass@host/db?sslmode=disable"\n',
    )
    writeFileSync(
      path.join(root, 'ormconfig.json'),
      '{"synchronize": true, "ssl": false}\n',
    )
    writeFileSync(
      path.join(root, 'jupyter_server_config.py'),
      "c.ServerApp.allow_root = True\nc.ServerApp.token = ''\nc.ServerApp.disable_check_xsrf = True\n",
    )
    writeFileSync(
      path.join(root, 'build.sbt'),
      'resolvers += "bad" at "http://repo.example.com"\nallowInsecureProtocol\naddSbtPlugin("org" % "p" % "1.0-SNAPSHOT")\n',
    )
    writeFileSync(
      path.join(root, 'vpn/client.ovpn'),
      'cipher BF-CBC\nauth SHA1\ntls-version-min 1.0\n',
    )
    writeFileSync(
      path.join(root, 'vpn/wg0.conf'),
      `PrivateKey = ${'A'.repeat(43)}=\n`,
    )

    const summary = checkDeclarativeRulePacks(root)
    assert.equal(summary.ok, false)
    assert.equal(summary.checkedFiles, 13)
    assert.equal(summary.violations.length, 28)

    // Clean Tauri v2 + clean Capacitor cover false branches of JSONC rule functions
    const tauriPack = PLATFORM_RULE_PACKS.find(
      p => p.id === 'tauri-capacitor-config',
    )!
    assert.deepEqual(
      tauriPack.checkText(
        'tauri.conf.json',
        JSON.stringify({
          app: { security: { csp: "default-src 'self'" } },
          tauri: { allowlist: { all: false } },
          server: { cleartext: false },
          android: { allowMixedContent: false },
        }),
      ),
      [],
    )
    assert.deepEqual(
      tauriPack.checkText(
        'capacitor.config.json',
        JSON.stringify({ android: { allowMixedContent: true } }),
      ).map(v => v.rule),
      ['capacitor-cleartext-enabled'],
    )
    assert.deepEqual(
      tauriPack.checkText('tauri.conf.json', JSON.stringify({ app: [] })),
      [],
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
