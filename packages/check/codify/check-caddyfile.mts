#!/usr/bin/env node
/**
 * @file Enforce Caddy (`Caddyfile`) server security hygiene: forbid
 *   `tls_insecure_skip_verify`, `auto_https off` / `disable_certs`,
 *   `file_server browse`, and exposing `admin 0.0.0.0:` on all interfaces.
 */

import { defineLineChecker } from './rule-engine.mts'
import type { LineCheckSummary, LineRuleViolation } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type CaddyfileRule =
  | 'caddy-tls-skip-verify'
  | 'caddy-auto-https-disabled'
  | 'caddy-file-server-browse'
  | 'caddy-public-admin-api'

export type CaddyfileViolation = LineRuleViolation<CaddyfileRule>
export type CaddyfileSummary = LineCheckSummary<CaddyfileRule>

const checker = defineLineChecker<CaddyfileRule>({
  id: 'caddyfile',
  label: 'Caddyfile',
  commentStyle: 'hash-inline',
  target: {
    kind: 'exts',
    exts: ['.Caddyfile'],
    names: new Set(['Caddyfile']),
  },
  rules: [
    {
      rule: 'caddy-tls-skip-verify',
      re: /\btls_insecure_skip_verify\b/u,
      message:
        'Do not disable upstream TLS verification (tls_insecure_skip_verify) in Caddyfile.',
    },
    {
      rule: 'caddy-auto-https-disabled',
      re: /\bauto_https\s+(?:off|disable_certs)\b/iu,
      message: 'Keep Caddy automatic HTTPS enabled.',
    },
    {
      rule: 'caddy-file-server-browse',
      re: /\bfile_server\s+browse\b/iu,
      message: 'Avoid file_server browse directory listings in Caddyfile.',
    },
    {
      rule: 'caddy-public-admin-api',
      re: /^admin\s+(?:0\.0\.0\.0|\[::\]):/iu,
      message: 'Bind Caddy admin API to localhost only, never 0.0.0.0 or [::].',
    },
  ],
})

export const checkCaddyfileText = checker.checkText
export const checkCaddyfile = checker.check
export const runCheckCaddyfileCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce Caddyfile security hygiene (TLS verify, auto_https, no file_server browse, localhost admin API)',
  help: 'Usage: node check-caddyfile.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckCaddyfileCli, meta)
}
