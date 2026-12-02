/**
 * @file Declarative rule packs for NoSQL, graph, cache, search, big-data,
 *   MLOps, vector DB, BI, CDC, and SQL proxy configs (10 packs).
 */

import { defineLineChecker } from './rule-engine.mts'
import type { DeclarativeChecker } from './rule-engine.mts'

const CASSANDRA_FILES = new Set(['cassandra.yaml', 'scylla.yaml'])
const MEMCACHED_VALKEY_FILES = new Set([
  'memcached.conf',
  'valkey.conf',
  'dragonfly.conf',
])
const OPENSEARCH_SOLR_FILES = new Set([
  'opensearch.yml',
  'opensearch_dashboards.yml',
  'solr.in.sh',
  'solr.xml',
])
const SPARK_FLINK_FILES = new Set(['spark-defaults.conf', 'flink-conf.yaml'])
const MLFLOW_RAY_FILES = new Set([
  'mlflow.yaml',
  'mlflow.env',
  'ray-cluster.yaml',
  'ray.yaml',
])
const VECTORDB_FILES = new Set([
  'qdrant.yaml',
  'milvus.yaml',
  'weaviate.yaml',
  'chroma.yaml',
])
const BI_FILES = new Set(['superset_config.py', 'metabase.env', 'redash.env'])
const KAFKA_CONNECT_FILES = new Set([
  'connect-distributed.properties',
  'connect-standalone.properties',
  'debezium.properties',
])
const SQL_PROXY_FILES = new Set([
  'pgbouncer.ini',
  'proxysql.cnf',
  'odyssey.conf',
])

export const DATA_ML_RULE_PACKS: readonly DeclarativeChecker[] = [
  defineLineChecker({
    id: 'cassandra-scylla-config',
    label: 'Cassandra/ScyllaDB config',
    target: { kind: 'names', names: CASSANDRA_FILES },
    rules: [
      {
        rule: 'cassandra-allow-all-authenticator',
        re: /^\s*authenticator\s*:\s*AllowAllAuthenticator\b/u,
        message:
          'Replace AllowAllAuthenticator with PasswordAuthenticator in Cassandra/ScyllaDB.',
      },
      {
        rule: 'cassandra-allow-all-authorizer',
        re: /^\s*authorizer\s*:\s*AllowAllAuthorizer\b/u,
        message:
          'Replace AllowAllAuthorizer with CassandraAuthorizer for role-based access control.',
      },
      {
        rule: 'cassandra-internode-encryption-none',
        re: /^\s*internode_encryption\s*:\s*none\b/iu,
        message:
          'Enable internode_encryption (all/dc/rack) in Cassandra/ScyllaDB.',
      },
      {
        rule: 'cassandra-public-listen',
        re: /^\s*(?:rpc_address|listen_address)\s*:\s*0\.0\.0\.0\b/u,
        message:
          'Bind Cassandra/ScyllaDB rpc_address/listen_address to private interfaces instead of 0.0.0.0.',
      },
    ],
  }),
  defineLineChecker({
    id: 'neo4j-config',
    label: 'Neo4j config',
    target: { kind: 'names', names: new Set(['neo4j.conf']) },
    rules: [
      {
        rule: 'neo4j-auth-disabled',
        re: /^\s*(?:dbms|server)\.security\.auth_enabled\s*=\s*false\b/iu,
        message: 'Keep Neo4j authentication enabled (auth_enabled=true).',
      },
      {
        rule: 'neo4j-unrestricted-procedures',
        re: /^\s*dbms\.security\.procedures\.unrestricted\s*=\s*\*\s*$/u,
        message:
          'Avoid unrestricted="*" for Neo4j procedures; allowlist specific packages only.',
      },
      {
        rule: 'neo4j-bolt-tls-disabled',
        re: /^\s*(?:server\.bolt|dbms\.connector\.bolt)\.tls_level\s*=\s*DISABLED\b/iu,
        message: 'Require TLS for Neo4j Bolt connections instead of DISABLED.',
      },
      {
        rule: 'neo4j-http-enabled',
        re: /^\s*(?:server\.http|dbms\.connector\.http)\.enabled\s*=\s*true\b/iu,
        message: 'Disable plaintext Neo4j HTTP connector in favor of HTTPS.',
      },
    ],
  }),
  defineLineChecker({
    id: 'memcached-valkey-config',
    label: 'Memcached/Valkey/Dragonfly config',
    target: { kind: 'names', names: MEMCACHED_VALKEY_FILES },
    rules: [
      {
        rule: 'memcached-public-listen',
        re: /^\s*-l\s+(?:0\.0\.0\.0|::)\b/u,
        message:
          'Bind Memcached to 127.0.0.1 or a private interface instead of 0.0.0.0/::.',
      },
      {
        rule: 'memcached-udp-enabled',
        re: /^\s*-U\s+(?!0\b)\d+\b/u,
        message:
          'Disable Memcached UDP (-U 0) to prevent amplification attacks.',
      },
      {
        rule: 'valkey-protected-mode-off',
        re: /^\s*(?:protected-mode\s+no|bind\s+(?:0\.0\.0\.0|::))\b/iu,
        message:
          'Keep protected-mode yes and private binds in Valkey/Dragonfly config.',
      },
    ],
  }),
  defineLineChecker({
    id: 'opensearch-solr-config',
    label: 'OpenSearch/Solr config',
    target: { kind: 'names', names: OPENSEARCH_SOLR_FILES },
    rules: [
      {
        rule: 'opensearch-security-disabled',
        re: /^\s*plugins\.security\.disabled\s*:\s*true\b/iu,
        message: 'Keep OpenSearch security plugin enabled in opensearch.yml.',
      },
      {
        rule: 'opensearch-ssl-verification-off',
        re: /\b(?:ssl\.verification_mode|ssl\.verificationMode)\s*:\s*none\b/iu,
        message: 'Enable full certificate verification for OpenSearch TLS.',
      },
      {
        rule: 'opensearch-public-bind',
        re: /^\s*network\.host\s*:\s*['"]?0\.0\.0\.0['"]?\b/u,
        message: 'Avoid binding OpenSearch directly to 0.0.0.0.',
      },
      {
        rule: 'solr-ssl-disabled',
        re: /^\s*SOLR_SSL_ENABLED\s*=\s*false\b/iu,
        message: 'Keep SOLR_SSL_ENABLED=true in solr.in.sh.',
      },
    ],
  }),
  defineLineChecker({
    id: 'spark-flink-config',
    label: 'Apache Spark/Flink config',
    target: { kind: 'names', names: SPARK_FLINK_FILES },
    rules: [
      {
        rule: 'spark-auth-disabled',
        re: /^\s*spark\.(?:authenticate|acls\.enable)\s+false\b/iu,
        message:
          'Keep spark.authenticate and spark.acls.enable enabled in spark-defaults.conf.',
      },
      {
        rule: 'spark-ssl-disabled',
        re: /^\s*spark\.(?:ssl\.enabled|network\.crypto\.enabled)\s+false\b/iu,
        message:
          'Enable TLS/network encryption for Spark cluster communication.',
      },
      {
        rule: 'flink-ssl-disabled',
        re: /^\s*security\.ssl\.(?:internal|rest)\.enabled\s*:\s*false\b/iu,
        message: 'Keep Flink internal and REST SSL enabled in flink-conf.yaml.',
      },
      {
        rule: 'flink-public-rest-bind',
        re: /^\s*rest\.bind-address\s*:\s*0\.0\.0\.0\b/u,
        message:
          'Avoid exposing Flink REST API on 0.0.0.0 without network isolation.',
      },
    ],
  }),
  defineLineChecker({
    id: 'mlflow-ray-config',
    label: 'MLflow/Ray config',
    target: { kind: 'names', names: MLFLOW_RAY_FILES },
    rules: [
      {
        rule: 'mlflow-insecure-tls',
        re: /\b(?:MLFLOW_TRACKING_INSECURE_TLS\s*=\s*true|insecure_tls\s*:\s*true)\b/iu,
        message: 'Keep TLS verification enabled for MLflow tracking servers.',
      },
      {
        rule: 'ray-dashboard-public',
        re: /\bdashboard-host\s*[:=]\s*['"]?0\.0\.0\.0\b/iu,
        message:
          'Bind Ray dashboard to 127.0.0.1 instead of 0.0.0.0 to prevent unauthenticated job execution.',
      },
      {
        rule: 'ml-plaintext-tracking-uri',
        re: /\b(?:MLFLOW_TRACKING_URI|tracking_uri)\s*[:=]\s*['"]?http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
        message: 'Use https:// for remote MLflow tracking URIs.',
      },
    ],
  }),
  defineLineChecker({
    id: 'vectordb-config',
    label: 'Vector DB config',
    target: { kind: 'names', names: VECTORDB_FILES },
    rules: [
      {
        rule: 'vectordb-tls-disabled',
        re: /^\s*(?:enable_tls|tls)\s*:\s*false\b/iu,
        message: 'Keep TLS enabled in vector database server configs.',
      },
      {
        rule: 'vectordb-anonymous-access',
        re: /\b(?:AUTHENTICATION_ANONYMOUS_ACCESS_ENABLED\s*[:=]\s*['"]?true|authorizationEnabled\s*:\s*false)\b/iu,
        message:
          'Disable anonymous access and keep authorization enabled on vector databases.',
      },
      {
        rule: 'vectordb-hardcoded-api-key',
        re: /^\s*api_key\s*:\s*['"]?(?!\$)[A-Za-z0-9._/+=-]{12,}/iu,
        message:
          'Inject vector database api_key via environment/secret manager instead of YAML.',
      },
    ],
  }),
  defineLineChecker({
    id: 'bi-analytics-config',
    label: 'Superset/Metabase/Redash config',
    target: { kind: 'names', names: BI_FILES },
    rules: [
      {
        rule: 'bi-hardcoded-secret-key',
        re: /^\s*(?:SECRET_KEY|MB_ENCRYPTION_SECRET_KEY|REDASH_COOKIE_SECRET)\s*=\s*['"]?(?!\$|os\.)[A-Za-z0-9._/+=-]{8,}/u,
        message:
          'Load BI secret/encryption keys from environment variables instead of hardcoding.',
      },
      {
        rule: 'bi-csrf-or-talisman-disabled',
        re: /^\s*(?:WTF_CSRF_ENABLED|TALISMAN_ENABLED)\s*=\s*False\b/u,
        message:
          'Keep CSRF protection and Talisman security headers enabled in Superset.',
      },
      {
        rule: 'bi-public-role-admin',
        re: /^\s*(?:PUBLIC_ROLE_LIKE|AUTH_ROLE_PUBLIC)\s*=\s*['"]Admin['"]/u,
        message:
          'Never grant Admin privileges to the unauthenticated public role.',
      },
    ],
  }),
  defineLineChecker({
    id: 'kafka-connect-debezium',
    label: 'Kafka Connect / Debezium config',
    target: { kind: 'names', names: KAFKA_CONNECT_FILES },
    rules: [
      {
        rule: 'kafka-connect-plaintext-protocol',
        re: /^\s*security\.protocol\s*=\s*PLAINTEXT\b/iu,
        message: 'Use SSL or SASL_SSL instead of PLAINTEXT in Kafka Connect.',
      },
      {
        rule: 'kafka-connect-hardcoded-password',
        re: /^\s*(?:database\.password|ssl\.keystore\.password)\s*=\s*(?!\$|\{)\S+/iu,
        message:
          'Use Kafka Connect config providers (${...}) instead of inline passwords.',
      },
      {
        rule: 'kafka-connect-ssl-endpoint-disabled',
        re: /^\s*ssl\.endpoint\.identification\.algorithm\s*=\s*$/u,
        message:
          'Keep ssl.endpoint.identification.algorithm=https to verify Kafka broker hostnames.',
      },
    ],
  }),
  defineLineChecker({
    id: 'pgbouncer-proxysql-config',
    label: 'PgBouncer/ProxySQL config',
    target: { kind: 'names', names: SQL_PROXY_FILES },
    commentStyle: 'hash-semi',
    rules: [
      {
        rule: 'pgbouncer-trust-auth',
        re: /^\s*auth_type\s*=\s*(?:trust|any)\b/iu,
        message:
          'Use scram-sha-256 instead of trust/any auth_type in pgbouncer.ini.',
      },
      {
        rule: 'pgbouncer-ssl-disabled',
        re: /^\s*(?:client|server)_tls_sslmode\s*=\s*disable\b/iu,
        message: 'Require TLS for PgBouncer client and server connections.',
      },
      {
        rule: 'pgbouncer-wildcard-listen',
        re: /^\s*listen_addr\s*=\s*(?:\*|0\.0\.0\.0)(?:\s|$)/u,
        message:
          'Bind PgBouncer listen_addr to specific private addresses instead of */0.0.0.0.',
      },
      {
        rule: 'proxysql-default-admin-creds',
        re: /\badmin_credentials\s*=\s*['"]admin:admin['"]/u,
        message: 'Change default ProxySQL admin:admin credentials.',
      },
    ],
  }),
]
