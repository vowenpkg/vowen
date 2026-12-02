export const SEC_DOMAIN = 'sec'

export const SEC_PRESETS = Object.freeze({
  ci: Object.freeze({
    description:
      'CI security gates: PURL Guard action shims, secret scanning, and soak checks',
    domain: SEC_DOMAIN,
    hooks: Object.freeze(['secret-scan']),
    id: 'sec/ci',
    packages: Object.freeze([
      '@vowen/purl-guard',
      '@vowen/security-scanner-core',
    ]),
    setup: Object.freeze(['setup/vpg', 'setup/tls']),
    workflows: Object.freeze(['vpg-binaries']),
  }),
  recommended: Object.freeze({
    description:
      'Default Vowen security posture: package-manager scanners, PURL Guard, and TLS trust',
    domain: SEC_DOMAIN,
    hooks: Object.freeze(['secret-scan', 'soak-guard']),
    id: 'sec/recommended',
    packages: Object.freeze([
      '@vowen/aube-security-scanner',
      '@vowen/bun-security-scanner',
      '@vowen/purl-guard',
      '@vowen/security-scanner-core',
    ]),
    setup: Object.freeze(['setup/security', 'setup/tls', 'setup/vpg']),
    workflows: Object.freeze([]),
  }),
  strict: Object.freeze({
    description:
      'Strict supply-chain security: all scanners, PURL Guard, TLS trust, soak, and attestation',
    domain: SEC_DOMAIN,
    hooks: Object.freeze(['attestation-guard', 'secret-scan', 'soak-guard']),
    id: 'sec/strict',
    packages: Object.freeze([
      '@vowen/aube-security-scanner',
      '@vowen/bun-security-scanner',
      '@vowen/purl-guard',
      '@vowen/security-scanner-core',
    ]),
    setup: Object.freeze(['setup/security', 'setup/tls', 'setup/vpg']),
    workflows: Object.freeze(['vpg-binaries']),
  }),
})

export function listSecPresets() {
  return Object.values(SEC_PRESETS)
}

export function getSecPreset(name) {
  return Object.hasOwn(SEC_PRESETS, name) ? SEC_PRESETS[name] : undefined
}
