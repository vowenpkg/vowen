#!/usr/bin/env node
/**
 * @file Enforce HAProxy (`haproxy.cfg`) security hygiene: forbid `verify none`
 *   on TLS backends, deprecated TLS versions (`SSLv3`, `TLSv1.0`, `TLSv1.1`,
 *   `force-sslv3`, `force-tlsv10`, `force-tlsv11`), plaintext `stats auth`
 *   credentials, and running as `user root`.
 */

import { defineLineChecker } from './rule-engine.mts'
import type { LineCheckSummary, LineRuleViolation } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type HaproxyRule =
  | 'haproxy-tls-verify-none'
  | 'haproxy-weak-tls-version'
  | 'haproxy-plaintext-stats-auth'
  | 'haproxy-root-user'

export type HaproxyViolation = LineRuleViolation<HaproxyRule>
export type HaproxyConfigSummary = LineCheckSummary<HaproxyRule>

const checker = defineLineChecker<HaproxyRule>({
  id: 'haproxy-config',
  label: 'HAProxy config',
  commentStyle: 'hash-inline',
  target: {
    kind: 'exts',
    exts: ['.cfg'],
    filter: name => name === 'haproxy.cfg' || name.endsWith('.haproxy.cfg'),
  },
  rules: [
    {
      rule: 'haproxy-tls-verify-none',
      re: /\bverify\s+none\b/iu,
      message:
        'Require backend TLS certificate verification (verify required) in HAProxy.',
    },
    {
      rule: 'haproxy-weak-tls-version',
      re: /(?:\bssl-min-ver\s+(?:SSLv3|TLSv1\.0|TLSv1\.1)\b|\bforce-(?:sslv3|tlsv10|tlsv11)\b)/iu,
      message: 'Enforce TLSv1.2+ in HAProxy ssl-min-ver configuration.',
    },
    {
      rule: 'haproxy-plaintext-stats-auth',
      re: /^stats\s+auth\s+[^:\s]+:(?!\$)\S+/iu,
      message: 'Avoid hardcoded plaintext credentials in HAProxy stats auth.',
    },
    {
      rule: 'haproxy-root-user',
      re: /^user\s+root\b/iu,
      message: 'Run HAProxy under a dedicated non-root user.',
    },
  ],
})

export const checkHaproxyText = checker.checkText
export const checkHaproxyConfig = checker.check
export const runCheckHaproxyConfigCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce HAProxy security hygiene (TLS verify required, TLSv1.2+, no hardcoded stats auth, non-root user)',
  help: 'Usage: node check-haproxy-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckHaproxyConfigCli, meta)
}
