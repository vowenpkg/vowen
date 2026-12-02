import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { DATA_ML_RULE_PACKS } from '../../../../packages/check/code-is-law/rule-packs-data-ml.mts'
import { INFRA_EDGE_RULE_PACKS } from '../../../../packages/check/code-is-law/rule-packs-infra-edge.mts'

function writeFixture(root: string, rel: string, content: string): void {
  const full = path.join(root, rel)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, content, 'utf8')
}

test('DATA_ML_RULE_PACKS enforce all 10 NoSQL, graph, cache, search, big-data, MLOps, vector DB, BI, CDC, and SQL proxy packs', () => {
  assert.equal(DATA_ML_RULE_PACKS.length, 10)
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-data-ml-packs-'))
  try {
    writeFixture(
      root,
      'db/cassandra.yaml',
      [
        'authenticator: AllowAllAuthenticator',
        'authorizer: AllowAllAuthorizer',
        'internode_encryption: none',
        'rpc_address: 0.0.0.0',
      ].join('\n'),
    )
    writeFixture(
      root,
      'db/neo4j.conf',
      [
        'server.security.auth_enabled=false',
        'dbms.security.procedures.unrestricted=*',
        'server.bolt.tls_level=DISABLED',
        'server.http.enabled=true',
      ].join('\n'),
    )
    writeFixture(
      root,
      'cache/memcached.conf',
      ['-U 0', '-l 0.0.0.0', '-U 11211'].join('\n'),
    )
    writeFixture(root, 'cache/valkey.conf', 'protected-mode no\n')
    writeFixture(
      root,
      'search/opensearch.yml',
      [
        'plugins.security.disabled: true',
        'ssl.verification_mode: none',
        'network.host: 0.0.0.0',
      ].join('\n'),
    )
    writeFixture(root, 'search/solr.in.sh', 'SOLR_SSL_ENABLED=false\n')
    writeFixture(
      root,
      'bigdata/spark-defaults.conf',
      ['spark.authenticate false', 'spark.ssl.enabled false'].join('\n'),
    )
    writeFixture(
      root,
      'bigdata/flink-conf.yaml',
      [
        'security.ssl.internal.enabled: false',
        'rest.bind-address: 0.0.0.0',
      ].join('\n'),
    )
    writeFixture(
      root,
      'ml/mlflow.env',
      [
        'MLFLOW_TRACKING_INSECURE_TLS=true',
        'MLFLOW_TRACKING_URI=http://mlflow.example.com:5000',
      ].join('\n'),
    )
    writeFixture(root, 'ml/ray-cluster.yaml', 'dashboard-host: 0.0.0.0\n')
    writeFixture(
      root,
      'vector/qdrant.yaml',
      ['enable_tls: false', 'api_key: supersecretapikey1234'].join('\n'),
    )
    writeFixture(
      root,
      'vector/weaviate.yaml',
      'AUTHENTICATION_ANONYMOUS_ACCESS_ENABLED=true\n',
    )
    writeFixture(
      root,
      'bi/superset_config.py',
      [
        'SECRET_KEY = "hardcodedsecret"',
        'WTF_CSRF_ENABLED = False',
        'PUBLIC_ROLE_LIKE = "Admin"',
      ].join('\n'),
    )
    writeFixture(
      root,
      'cdc/connect-distributed.properties',
      [
        'security.protocol=PLAINTEXT',
        'database.password=rawsecretpw',
        'ssl.endpoint.identification.algorithm=',
      ].join('\n'),
    )
    writeFixture(
      root,
      'sql/pgbouncer.ini',
      [
        '; auth_type = trust ignored comment',
        'auth_type = trust',
        'client_tls_sslmode = disable',
        'listen_addr = *',
      ].join('\n'),
    )
    writeFixture(
      root,
      'sql/proxysql.cnf',
      'admin_credentials="admin:admin"\n',
    )

    const rules = new Set<string>()
    let totalViolations = 0
    for (const pack of DATA_ML_RULE_PACKS) {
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

test('INFRA_EDGE_RULE_PACKS enforce all 10 DNS, mail, LDAP, SNMP/NTP, firewall, runtime, registry, ZTNA, SPIRE, and supply-chain packs', () => {
  assert.equal(INFRA_EDGE_RULE_PACKS.length, 10)
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-infra-edge-packs-'))
  try {
    writeFixture(
      root,
      'dns/named.conf.options',
      [
        '// allow-recursion { any; };',
        'allow-recursion { any; };',
        'allow-transfer { any; };',
        'dnssec-validation no;',
      ].join('\n'),
    )
    writeFixture(
      root,
      'mail/dovecot.conf',
      [
        'ssl_min_protocol = TLSv1.2',
        'disable_plaintext_auth = no',
        'ssl = no',
        'ssl_min_protocol = TLSv1.1',
      ].join('\n'),
    )
    writeFixture(root, 'mail/main.cf', 'mynetworks = 0.0.0.0/0\n')
    writeFixture(
      root,
      'ldap/ldap.conf',
      ['TLS_REQCERT never', 'URI ldap://ldap.example.com'].join('\n'),
    )
    writeFixture(
      root,
      'ldap/slapd.conf',
      ['rootpw {SSHA}hashedvalue', 'rootpw cleartextsecret'].join('\n'),
    )
    writeFixture(
      root,
      'net/snmpd.conf',
      ['rocommunity public', 'rwcommunity custom 0.0.0.0'].join('\n'),
    )
    writeFixture(root, 'net/ntp.conf', 'enable monitor\n')
    writeFixture(root, 'fw/iptables.rules', ':INPUT ACCEPT [0:0]\n')
    writeFixture(root, 'fw/ufw.conf', 'ENABLED=no\n')
    writeFixture(root, 'fw/pf.conf', 'pass quick all\n')
    writeFixture(
      root,
      'runtime/daemon.json',
      [
        '{',
        '  "insecure-registries": ["registry.local:5000"],',
        '  "hosts": ["tcp://0.0.0.0:2375"],',
        '  "no-new-privileges": false',
        '}',
      ].join('\n'),
    )
    writeFixture(
      root,
      'registry/harbor.yml',
      ['harbor_admin_password: Harbor12345', 'skip_tls_verify: true'].join('\n'),
    )
    writeFixture(
      root,
      'registry/zot-config.json',
      '{ "allowAnonymous": true }\n',
    )
    writeFixture(
      root,
      'ztna/tailscale-acl.hujson',
      [
        '// {"src": ["*"], "dst": ["*:*"]}',
        '{"action": "accept", "src": ["*"], "dst": ["*:*"]}',
      ].join('\n'),
    )
    writeFixture(root, 'ztna/teleport.yaml', 'proxy_checks_host_keys: no\n')
    writeFixture(
      root,
      'ztna/headscale.yaml',
      [
        'server_url: http://headscale.example.com',
        'grpc_allow_insecure: true',
      ].join('\n'),
    )
    writeFixture(
      root,
      'spire/spire-agent.conf',
      [
        'insecure_bootstrap = true',
        'socket_path = "/tmp/agent.sock"',
        'join_token = "deadbeef12345678"',
      ].join('\n'),
    )
    writeFixture(
      root,
      'supply/cosign.yaml',
      ['insecure-ignore-tlog: true', 'skip-rekor: true'].join('\n'),
    )
    writeFixture(root, 'supply/syft.yaml', 'insecure-skip-tls-verify: true\n')

    const rules = new Set<string>()
    let totalViolations = 0
    for (const pack of INFRA_EDGE_RULE_PACKS) {
      const res = pack.check(root)
      assert.equal(res.ok, false, `expected ${pack.id} to report violations`)
      totalViolations += res.violations.length
      for (const v of res.violations) {
        rules.add(v.rule)
      }
    }
    assert.equal(totalViolations, 32)
    assert.equal(rules.size, 32)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
