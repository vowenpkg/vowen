/**
 * @file Declarative rule packs for DNS, mail, LDAP, SNMP/NTP, firewall,
 *   container runtimes, registries, ZTNA, SPIRE, and SBOM/Cosign configs (10
 *   packs).
 */

import { defineLineChecker } from './rule-engine.mts'
import type { DeclarativeChecker } from './rule-engine.mts'

const DNS_FILES = new Set([
  'Corefile',
  'named.conf',
  'named.conf.options',
  'unbound.conf',
])
const MAIL_FILES = new Set([
  'main.cf',
  'dovecot.conf',
  '10-ssl.conf',
  '10-auth.conf',
])
const LDAP_FILES = new Set(['slapd.conf', 'ldap.conf', 'sssd.conf'])
const SNMP_NTP_FILES = new Set(['snmpd.conf', 'chrony.conf', 'ntp.conf'])
const FIREWALL_FILES = new Set([
  'nftables.conf',
  'iptables.rules',
  'ufw.conf',
  'pf.conf',
])
const CONTAINER_RUNTIME_FILES = new Set([
  'containerd.toml',
  'crio.conf',
  'daemon.json',
  'registries.conf',
])
const REGISTRY_FILES = new Set([
  'harbor.yml',
  'harbor.yaml',
  'registry-config.yml',
  'zot-config.json',
])
const ZTNA_FILES = new Set([
  'teleport.yaml',
  'tailscale-acl.hujson',
  'policy.hujson',
  'headscale.yaml',
])
const SPIRE_FILES = new Set(['spire-server.conf', 'spire-agent.conf'])
const SUPPLY_CHAIN_VERIFY_FILES = new Set([
  'cosign.yaml',
  'slsa-verifier.yaml',
  'syft.yaml',
  '.syft.yaml',
])

export const INFRA_EDGE_RULE_PACKS: readonly DeclarativeChecker[] = [
  defineLineChecker({
    id: 'coredns-bind-config',
    label: 'CoreDNS/BIND/Unbound config',
    target: { kind: 'names', names: DNS_FILES },
    commentStyle: 'hash-slash',
    rules: [
      {
        rule: 'dns-open-recursion',
        re: /\ballow-recursion\s*\{\s*any\s*;/iu,
        message:
          'Restrict DNS recursion to trusted internal networks instead of any.',
      },
      {
        rule: 'dns-open-zone-transfer',
        re: /\b(?:allow-transfer\s*\{\s*any\s*;|transfer\s*\{\s*to\s+\*)/iu,
        message:
          'Restrict DNS zone transfers (AXFR) to authorized secondary servers.',
      },
      {
        rule: 'dns-dnssec-disabled',
        re: /\bdnssec-(?:validation|enable)\s+no\b/iu,
        message: 'Keep DNSSEC validation enabled in BIND/Unbound configs.',
      },
    ],
  }),
  defineLineChecker({
    id: 'postfix-dovecot-mail',
    label: 'Postfix/Dovecot mail config',
    target: { kind: 'names', names: MAIL_FILES },
    rules: [
      {
        rule: 'mail-plaintext-auth-allowed',
        re: /^\s*disable_plaintext_auth\s*=\s*no\b/iu,
        message: 'Keep disable_plaintext_auth = yes in Dovecot.',
      },
      {
        rule: 'mail-ssl-disabled',
        re: /^\s*(?:ssl\s*=\s*no|smtpd_tls_security_level\s*=\s*none)\b/iu,
        message: 'Keep TLS enabled for Postfix and Dovecot mail servers.',
      },
      {
        rule: 'mail-open-relay',
        re: /^\s*mynetworks\s*=\s*0\.0\.0\.0\/0\b/u,
        message:
          'Never configure Postfix mynetworks = 0.0.0.0/0 (open mail relay).',
      },
      {
        rule: 'mail-weak-tls-protocol',
        re: /^\s*ssl_min_protocol\s*=\s*(?:SSLv[23]|TLSv1(?:\.0|\.1)?)(?!\.\d)\b/iu,
        message: 'Set ssl_min_protocol to TLSv1.2 or higher in Dovecot.',
      },
    ],
  }),
  defineLineChecker({
    id: 'ldap-sssd-config',
    label: 'OpenLDAP/SSSD config',
    target: { kind: 'names', names: LDAP_FILES },
    rules: [
      {
        rule: 'ldap-tls-reqcert-never',
        re: /^\s*(?:TLS_REQCERT|ldap_tls_reqcert)\s*[= ]\s*(?:never|allow)\b/iu,
        message: 'Set TLS_REQCERT/ldap_tls_reqcert to demand or hard.',
      },
      {
        rule: 'ldap-plaintext-uri',
        re: /^\s*(?:URI|ldap_uri)\s*[= ]\s*ldap:\/\/(?!(?:localhost|127\.0\.0\.1))/iu,
        message:
          'Use ldaps:// instead of plaintext ldap:// for remote directory servers.',
      },
      {
        rule: 'ldap-cleartext-rootpw',
        re: /^\s*rootpw\s+(?!\{(?:SSHA|ARGON2|PBKDF2|CRYPT)\}|\$)\S+/iu,
        message:
          'Hash OpenLDAP rootpw values (SSHA/Argon2) instead of storing cleartext.',
      },
    ],
  }),
  defineLineChecker({
    id: 'snmp-ntp-network',
    label: 'SNMP/NTP network config',
    target: { kind: 'names', names: SNMP_NTP_FILES },
    rules: [
      {
        rule: 'snmp-default-community',
        re: /^\s*r[ow]community6?\s+(?:public|private)\b/iu,
        message:
          'Do not use default SNMP public/private community strings; prefer SNMPv3.',
      },
      {
        rule: 'snmp-rw-world',
        re: /^\s*rwcommunity6?\s+\S+\s+(?:default|0\.0\.0\.0(?:\/0)?)\b/iu,
        message: 'Never grant world-accessible rwcommunity in snmpd.conf.',
      },
      {
        rule: 'ntp-monlist-enabled',
        re: /^\s*enable\s+monitor\b/iu,
        message:
          'Disable NTP monitor/monlist to prevent amplification DDoS attacks.',
      },
    ],
  }),
  defineLineChecker({
    id: 'firewall-rules-config',
    label: 'Firewall rules config',
    target: { kind: 'names', names: FIREWALL_FILES },
    rules: [
      {
        rule: 'firewall-default-accept-input',
        re: /(?:^:INPUT\s+ACCEPT\b|\bhook\s+input\b[^\n]*\bpolicy\s+accept\b)/iu,
        message:
          'Use a default-deny (drop/reject) policy on firewall input chains.',
      },
      {
        rule: 'firewall-ufw-disabled',
        re: /^\s*ENABLED\s*=\s*no\b/iu,
        message: 'Keep UFW enabled (ENABLED=yes) in ufw.conf.',
      },
      {
        rule: 'firewall-pass-all',
        re: /^\s*(?:pass\s+(?:quick\s+|in\s+)?all\b|-A\s+INPUT\s+-j\s+ACCEPT\s*$)/iu,
        message: 'Avoid blanket allow-all ingress rules in firewall configs.',
      },
    ],
  }),
  defineLineChecker({
    id: 'container-runtime-config',
    label: 'containerd/CRI-O/Docker daemon config',
    target: { kind: 'names', names: CONTAINER_RUNTIME_FILES },
    rules: [
      {
        rule: 'container-runtime-insecure-registry',
        re: /(?:"insecure-registries"|^\s*(?:insecure_skip_verify|insecure)\s*=\s*true\b)/iu,
        message:
          'Avoid insecure registries and TLS verification bypasses in container runtime configs.',
      },
      {
        rule: 'docker-daemon-tcp-unencrypted',
        re: /\btcp:\/\/0\.0\.0\.0:2375\b/u,
        message:
          'Never expose unencrypted Docker daemon API on tcp://0.0.0.0:2375.',
      },
      {
        rule: 'container-runtime-no-new-privs-off',
        re: /"no-new-privileges"\s*:\s*false\b/u,
        message: 'Keep "no-new-privileges": true in Docker daemon.json.',
      },
    ],
  }),
  defineLineChecker({
    id: 'registry-harbor-config',
    label: 'Harbor/OCI Registry config',
    target: { kind: 'names', names: REGISTRY_FILES },
    rules: [
      {
        rule: 'harbor-default-admin-password',
        re: /^\s*harbor_admin_password\s*:\s*['"]?(?!\$)\S+/iu,
        message:
          'Do not commit plaintext harbor_admin_password values in harbor.yml.',
      },
      {
        rule: 'registry-tls-insecure',
        re: /^\s*(?:insecure|skip_tls_verify)\s*:\s*true\b/iu,
        message: 'Keep TLS verification enabled for container registries.',
      },
      {
        rule: 'registry-anonymous-push',
        re: /(?:"allowAnonymous"\s*:\s*true|^\s*allow_anonymous\s*:\s*true\b)/iu,
        message: 'Disable anonymous access in private OCI registry configs.',
      },
    ],
  }),
  defineLineChecker({
    id: 'ztna-teleport-headscale',
    label: 'Teleport/Tailscale/Headscale config',
    target: { kind: 'names', names: ZTNA_FILES },
    commentStyle: 'hash-slash',
    rules: [
      {
        rule: 'ztna-wildcard-acl',
        re: /"src"\s*:\s*\[\s*"\*"\s*\][^\n]*"dst"\s*:\s*\[\s*"\*:\*"\s*\]/u,
        message:
          'Avoid blanket src:["*"] -> dst:["*:*"] Tailscale ACL rules; scope by group/tag.',
      },
      {
        rule: 'teleport-insecure-mode',
        re: /^\s*(?:insecure\s*:\s*true|proxy_checks_host_keys\s*:\s*no)\b/iu,
        message: 'Keep host key checking and TLS enabled in Teleport config.',
      },
      {
        rule: 'headscale-plaintext-url',
        re: /^\s*server_url\s*:\s*['"]?http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
        message: 'Use https:// for Headscale server_url.',
      },
      {
        rule: 'headscale-grpc-insecure',
        re: /^\s*grpc_allow_insecure\s*:\s*true\b/iu,
        message: 'Keep grpc_allow_insecure: false in headscale.yaml.',
      },
    ],
  }),
  defineLineChecker({
    id: 'spire-identity-config',
    label: 'SPIFFE/SPIRE config',
    target: { kind: 'names', names: SPIRE_FILES },
    rules: [
      {
        rule: 'spire-insecure-bootstrap',
        re: /^\s*insecure_bootstrap\s*=\s*true\b/iu,
        message:
          'Disable insecure_bootstrap in spire-agent.conf and provide a trust bundle.',
      },
      {
        rule: 'spire-tmp-socket-path',
        re: /^\s*socket_path\s*=\s*"\/tmp\//u,
        message:
          'Avoid placing SPIRE Workload/Admin sockets inside world-writable /tmp.',
      },
      {
        rule: 'spire-hardcoded-join-token',
        re: /^\s*join_token\s*=\s*"(?!\$)[A-Za-z0-9._-]{8,}"/u,
        message:
          'Pass SPIRE join tokens dynamically at runtime instead of committing them to config.',
      },
    ],
  }),
  defineLineChecker({
    id: 'cosign-syft-supply-chain',
    label: 'Cosign/SLSA/Syft config',
    target: { kind: 'names', names: SUPPLY_CHAIN_VERIFY_FILES },
    rules: [
      {
        rule: 'cosign-ignore-tlog-or-sct',
        re: /\binsecure-ignore-(?:tlog|sct)\s*:\s*true\b/iu,
        message:
          'Do not bypass transparency log (Rekor) or SCT verification in Cosign config.',
      },
      {
        rule: 'cosign-skip-rekor',
        re: /^\s*(?:skip-rekor|offline)\s*:\s*true\b/iu,
        message: 'Keep online Rekor transparency log verification enabled.',
      },
      {
        rule: 'sbom-insecure-registry',
        re: /^\s*(?:insecure-use-http|insecure-skip-tls-verify)\s*:\s*true\b/iu,
        message:
          'Keep HTTPS and TLS verification enabled for Syft/SBOM registry scans.',
      },
    ],
  }),
]
