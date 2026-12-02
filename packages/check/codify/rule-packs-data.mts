/**
 * @file Declarative rule packs (Passes 1–10): databases, brokers, search
 *   clusters, secret stores, and service meshes (MongoDB, MySQL, Kafka,
 *   RabbitMQ, Elasticsearch/OpenSearch, ClickHouse, Grafana, Vault,
 *   Consul/Nomad, etcd).
 */

import { defineLineChecker } from './rule-engine.mts'
import type { DeclarativeChecker } from './rule-engine.mts'

export const DATA_INFRA_RULE_PACKS: readonly DeclarativeChecker[] = [
  defineLineChecker({
    id: 'mongodb-config',
    label: 'MongoDB config',
    target: { kind: 'names', names: new Set(['mongod.conf']) },
    rules: [
      {
        rule: 'mongo-auth-disabled',
        re: /\bauthorization\s*:\s*disabled\b/iu,
        message: 'Keep security.authorization: enabled in mongod.conf.',
      },
      {
        rule: 'mongo-public-bind',
        re: /\bbindIp\s*:\s*['"]?(?:0\.0\.0\.0|::)['"]?\b/u,
        message: 'Avoid binding MongoDB publicly to 0.0.0.0 or ::.',
      },
      {
        rule: 'mongo-tls-disabled',
        re: /\bmode\s*:\s*disabled\b/iu,
        message: 'Do not disable TLS mode in mongod.conf.',
      },
    ],
  }),
  defineLineChecker({
    id: 'mysql-config',
    label: 'MySQL config',
    target: { kind: 'names', names: new Set(['my.cnf', 'mysqld.cnf']) },
    rules: [
      {
        rule: 'mysql-skip-grant-tables',
        re: /^skip-grant-tables\b/iu,
        message: 'Never commit skip-grant-tables in MySQL config.',
      },
      {
        rule: 'mysql-public-bind',
        re: /^bind-address\s*=\s*(?:0\.0\.0\.0|::)\b/iu,
        message: 'Avoid binding MySQL publicly to 0.0.0.0 or ::.',
      },
      {
        rule: 'mysql-insecure-transport',
        re: /^require_secure_transport\s*=\s*(?:OFF|0|false)\b/iu,
        message: 'Keep require_secure_transport = ON in MySQL config.',
      },
      {
        rule: 'mysql-local-infile',
        re: /^local[_-]infile\s*=\s*(?:ON|1|true)\b/iu,
        message:
          'Disable local_infile in MySQL config to prevent client file-read attacks.',
      },
    ],
  }),
  defineLineChecker({
    id: 'kafka-config',
    label: 'Kafka config',
    target: {
      kind: 'names',
      names: new Set(['server.properties', 'kafka.properties']),
    },
    rules: [
      {
        rule: 'kafka-allow-everyone',
        re: /^allow\.everyone\.if\.no\.acl\.found\s*=\s*true\b/iu,
        message:
          'Set allow.everyone.if.no.acl.found=false in Kafka broker config.',
      },
      {
        rule: 'kafka-plaintext-public-listener',
        re: /\bPLAINTEXT:\/\/0\.0\.0\.0:/u,
        message: 'Avoid exposing PLAINTEXT Kafka listeners on 0.0.0.0.',
      },
      {
        rule: 'kafka-ssl-hostname-disabled',
        re: /^ssl\.endpoint\.identification\.algorithm\s*=\s*$/u,
        message:
          'Keep ssl.endpoint.identification.algorithm=https in Kafka config.',
      },
    ],
  }),
  defineLineChecker({
    id: 'rabbitmq-config',
    label: 'RabbitMQ config',
    target: { kind: 'names', names: new Set(['rabbitmq.conf']) },
    rules: [
      {
        rule: 'rabbitmq-remote-guest',
        re: /^loopback_users\.guest\s*=\s*false\b/iu,
        message:
          'Do not allow remote RabbitMQ guest logins (loopback_users.guest = false).',
      },
      {
        rule: 'rabbitmq-tls-verify-none',
        re: /^ssl_options\.verify\s*=\s*verify_none\b/iu,
        message:
          'Require peer certificate verification (ssl_options.verify = verify_peer) in RabbitMQ.',
      },
      {
        rule: 'rabbitmq-default-guest-pass',
        re: /^default_pass\s*=\s*guest\b/iu,
        message: 'Do not use default_pass = guest in rabbitmq.conf.',
      },
    ],
  }),
  defineLineChecker({
    id: 'elasticsearch-config',
    label: 'Elasticsearch/OpenSearch config',
    target: {
      kind: 'names',
      names: new Set(['elasticsearch.yml', 'opensearch.yml']),
    },
    rules: [
      {
        rule: 'es-security-disabled',
        re: /^(?:xpack\.security\.enabled\s*:\s*false|plugins\.security\.disabled\s*:\s*true)\b/iu,
        message: 'Keep Elasticsearch/OpenSearch security enabled.',
      },
      {
        rule: 'es-wildcard-cors',
        re: /^http\.cors\.allow-origin\s*:\s*['"]?\*['"]?\s*$/iu,
        message:
          'Avoid wildcard http.cors.allow-origin: "*" in Elasticsearch/OpenSearch.',
      },
      {
        rule: 'es-public-network-host',
        re: /^network\.host\s*:\s*['"]?0\.0\.0\.0['"]?\s*$/u,
        message:
          'Avoid binding Elasticsearch/OpenSearch network.host to 0.0.0.0 without explicit firewalling.',
      },
    ],
  }),
  defineLineChecker({
    id: 'clickhouse-config',
    label: 'ClickHouse config',
    target: {
      kind: 'names',
      names: new Set(['clickhouse-server.xml', 'clickhouse-users.xml']),
    },
    commentStyle: 'xml',
    rules: [
      {
        rule: 'clickhouse-empty-password',
        re: /<password>\s*<\/password>/iu,
        message:
          'Never configure empty <password></password> entries in ClickHouse.',
      },
      {
        rule: 'clickhouse-tls-verify-none',
        re: /<verificationMode>\s*none\s*<\/verificationMode>/iu,
        message: 'Require strict TLS <verificationMode> in ClickHouse.',
      },
    ],
  }),
  defineLineChecker({
    id: 'grafana-config',
    label: 'Grafana config',
    target: { kind: 'names', names: new Set(['grafana.ini']) },
    rules: [
      {
        rule: 'grafana-cookie-insecure',
        re: /^cookie_secure\s*=\s*false\b/iu,
        message: 'Keep cookie_secure = true in grafana.ini.',
      },
      {
        rule: 'grafana-html-sanitize-disabled',
        re: /^disable_sanitize_html\s*=\s*true\b/iu,
        message:
          'Keep HTML sanitization enabled (disable_sanitize_html = false) in Grafana.',
      },
      {
        rule: 'grafana-anonymous-admin',
        re: /^org_role\s*=\s*Admin\b/iu,
        message: 'Never grant Admin role to anonymous/default Grafana users.',
      },
    ],
  }),
  defineLineChecker({
    id: 'vault-config',
    label: 'HashiCorp Vault config',
    target: {
      kind: 'names',
      names: new Set(['vault.hcl', 'vault-server.hcl']),
    },
    rules: [
      {
        rule: 'vault-tls-disabled',
        re: /\btls_disable\s*=\s*(?:true|1|['"]true['"])\b/iu,
        message: 'Keep TLS enabled in HashiCorp Vault listener config.',
      },
      {
        rule: 'vault-mlock-disabled',
        re: /\bdisable_mlock\s*=\s*true\b/iu,
        message: 'Keep mlock enabled (disable_mlock = false) in Vault.',
      },
      {
        rule: 'vault-raw-storage-enabled',
        re: /\braw_storage_endpoint\s*=\s*true\b/iu,
        message: 'Do not enable raw_storage_endpoint in Vault.',
      },
    ],
  }),
  defineLineChecker({
    id: 'consul-nomad-config',
    label: 'Consul/Nomad config',
    target: { kind: 'names', names: new Set(['consul.hcl', 'nomad.hcl']) },
    rules: [
      {
        rule: 'consul-tls-verify-disabled',
        re: /\bverify_(?:incoming|outgoing)\s*=\s*false\b/iu,
        message:
          'Keep verify_incoming and verify_outgoing enabled in Consul/Nomad.',
      },
      {
        rule: 'consul-acl-default-allow',
        re: /\bdefault_policy\s*=\s*['"]allow['"]/iu,
        message: 'Set ACL default_policy = "deny" in Consul/Nomad.',
      },
      {
        rule: 'consul-script-checks-enabled',
        re: /\benable_script_checks\s*=\s*true\b/iu,
        message:
          'Avoid enable_script_checks = true; use enable_local_script_checks if required.',
      },
    ],
  }),
  defineLineChecker({
    id: 'etcd-config',
    label: 'etcd config',
    target: { kind: 'names', names: new Set(['etcd.conf.yml', 'etcd.yaml']) },
    rules: [
      {
        rule: 'etcd-auto-tls',
        re: /^auto-tls\s*:\s*true\b/iu,
        message:
          'Use provisioned CA certificates instead of self-signed auto-tls in etcd.',
      },
      {
        rule: 'etcd-client-cert-auth-disabled',
        re: /^(?:peer-)?client-cert-auth\s*:\s*false\b/iu,
        message:
          'Keep client-cert-auth and peer-client-cert-auth enabled in etcd.',
      },
      {
        rule: 'etcd-plaintext-public-url',
        re: /\bhttp:\/\/0\.0\.0\.0:/u,
        message: 'Use https:// for public etcd listen URLs.',
      },
    ],
  }),
]
