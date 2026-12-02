#!/usr/bin/env node
/**
 * @file Enforce Vagrant (`Vagrantfile`) VM security hygiene: forbid
 *   `ssh.insert_key = false`, plaintext `http://` box URLs, `curl|wget` piped
 *   into a shell, and forwarding ports bound to `0.0.0.0`.
 */

import { definePresenceLineChecker } from './rule-engine.mts'
import type { LineRuleViolation, PresenceCheckSummary } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type VagrantfileRule =
  | 'vagrant-default-ssh-key'
  | 'vagrant-plaintext-box-url'
  | 'vagrant-curl-pipe-shell'
  | 'vagrant-public-port-bind'

export type VagrantfileViolation = LineRuleViolation<VagrantfileRule>
export type VagrantfileSummary = PresenceCheckSummary<VagrantfileRule>

const checker = definePresenceLineChecker<VagrantfileRule>({
  id: 'vagrantfile',
  label: 'Vagrantfile',
  file: 'Vagrantfile',
  rules: [
    {
      rule: 'vagrant-default-ssh-key',
      re: /\bssh\.insert_key\s*=\s*false\b/u,
      message:
        'Keep config.ssh.insert_key = true so VMs rotate the default Vagrant SSH key.',
    },
    {
      rule: 'vagrant-plaintext-box-url',
      re: /\bbox_url\s*=\s*['"]http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
      message: 'Use https:// for Vagrant box_url downloads.',
    },
    {
      rule: 'vagrant-curl-pipe-shell',
      re: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u,
      message:
        'Avoid piping remote curl/wget scripts into a shell in Vagrantfile provisioners.',
    },
    {
      rule: 'vagrant-public-port-bind',
      re: /\bhost_ip\s*:\s*['"]0\.0\.0\.0['"]/u,
      message: 'Bind Vagrant forwarded ports to 127.0.0.1 instead of 0.0.0.0.',
    },
  ],
})

export const checkVagrantfileText = checker.checkText
export const checkVagrantfile = checker.check
export const runCheckVagrantfileCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce Vagrantfile VM security hygiene (SSH key rotation, HTTPS boxes, no curl-pipe-sh, localhost port binding)',
  help: 'Usage: node check-vagrantfile.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckVagrantfileCli, meta)
}
