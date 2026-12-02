#!/usr/bin/env node
/**
 * @file Enforce Ansible security hygiene across `ansible.cfg` and playbook/role
 *   YAML files: forbid `host_key_checking = False`,
 *   `allow_world_readable_tmpfiles = True`, `validate_certs: false/no`,
 *   `curl|wget` piped to a shell, and plaintext `ansible_password` /
 *   `ansible_become_pass`.
 */

import { defineLineChecker } from './rule-engine.mts'
import type { LineCheckSummary, LineRuleViolation } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type AnsibleRule =
  | 'ansible-host-key-checking-disabled'
  | 'ansible-world-readable-tmpfiles'
  | 'ansible-tls-validation-disabled'
  | 'ansible-curl-pipe-shell'
  | 'ansible-plaintext-password'

export type AnsibleViolation = LineRuleViolation<AnsibleRule>
export type AnsibleHygieneSummary = LineCheckSummary<AnsibleRule>

const checker = defineLineChecker<AnsibleRule>({
  id: 'ansible-hygiene',
  label: 'Ansible hygiene',
  commentStyle: 'hash-semi',
  target: {
    kind: 'union',
    targets: [
      { kind: 'exact', paths: ['ansible.cfg'] },
      {
        kind: 'walk',
        dirs: ['playbooks', 'roles', 'ansible'],
        match: name =>
          name === 'ansible.cfg' ||
          name.endsWith('.yml') ||
          name.endsWith('.yaml'),
      },
    ],
  },
  rules: [
    {
      rule: 'ansible-host-key-checking-disabled',
      re: /\bhost_key_checking\s*[:=]\s*(?:false|no|0)\b/iu,
      message: 'Keep SSH host_key_checking enabled in Ansible configuration.',
    },
    {
      rule: 'ansible-world-readable-tmpfiles',
      re: /\ballow_world_readable_tmpfiles\s*[:=]\s*(?:true|yes|1)\b/iu,
      message: 'Do not enable allow_world_readable_tmpfiles in Ansible.',
    },
    {
      rule: 'ansible-tls-validation-disabled',
      re: /\bvalidate_certs\s*:\s*(?:false|no)\b/iu,
      message: 'Keep validate_certs: true in Ansible tasks.',
    },
    {
      rule: 'ansible-curl-pipe-shell',
      re: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u,
      message: 'Avoid piping curl/wget into a shell in Ansible tasks.',
    },
    {
      rule: 'ansible-plaintext-password',
      re: /\bansible_(?:ssh_pass|password|become_pass(?:word)?)\s*:\s*(?!['"]?\{\{)[^\s#]+/iu,
      message:
        'Use Ansible Vault or variables ({{ ... }}) instead of plaintext passwords.',
    },
  ],
})

export const checkAnsibleText = checker.checkText
export const checkAnsibleHygiene = checker.check
export const runCheckAnsibleHygieneCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce Ansible security hygiene (host_key_checking, validate_certs, no world-readable tmpfiles or plaintext passwords)',
  help: 'Usage: node check-ansible-hygiene.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckAnsibleHygieneCli, meta)
}
