#!/usr/bin/env node
/**
 * @file Enforce Nginx reverse-proxy configuration security: forbid
 *   `server_tokens on`, deprecated TLS protocols (`SSLv2`/`SSLv3`/`TLSv1`/
 *   `TLSv1.1`), `autoindex on`, `proxy_ssl_verify off`, and wildcard CORS with
 *   credentials enabled.
 */

import { discoverTargetFiles } from './rule-engine.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { readTextCached } from './shared.mts'

export interface NginxViolation {
  file: string
  line: number
  rule:
    | 'nginx-server-tokens-enabled'
    | 'nginx-weak-tls-protocol'
    | 'nginx-autoindex-enabled'
    | 'nginx-proxy-ssl-verify-off'
    | 'nginx-wildcard-cors-credentials'
  message: string
}

export interface NginxConfigSummary {
  ok: boolean
  checkedFiles: number
  violations: NginxViolation[]
}

const RULES: ReadonlyArray<{
  rule: Exclude<NginxViolation['rule'], 'nginx-wildcard-cors-credentials'>
  re: RegExp
  message: string
}> = [
  {
    rule: 'nginx-server-tokens-enabled',
    re: /\bserver_tokens\s+on\s*;/iu,
    message: 'Set server_tokens off; to avoid leaking Nginx version details.',
  },
  {
    rule: 'nginx-weak-tls-protocol',
    re: /\bssl_protocols\b[^;]*\b(?:SSLv2|SSLv3|TLSv1(?:\.0|\.1)?(?!\.\d))(?:\s|;|$)/u,
    message: 'Allow only TLSv1.2 and TLSv1.3 in ssl_protocols.',
  },
  {
    rule: 'nginx-autoindex-enabled',
    re: /\bautoindex\s+on\s*;/iu,
    message: 'Disable autoindex (autoindex off;) to prevent directory listing.',
  },
  {
    rule: 'nginx-proxy-ssl-verify-off',
    re: /\bproxy_ssl_verify\s+off\s*;/iu,
    message: 'Keep proxy_ssl_verify on; to verify upstream TLS certificates.',
  },
]

export function checkNginxConfigText(
  relFile: string,
  text: string,
): NginxViolation[] {
  const violations: NginxViolation[] = []
  const lines = text.split('\n')
  let hasWildcardOrigin = false
  let credsLine = 0

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.replace(/#.*$/u, '').trim()
    if (!trimmed) {
      continue
    }
    const lineNo = index + 1
    for (const spec of RULES) {
      if (spec.re.test(trimmed)) {
        violations.push({
          file: relFile,
          line: lineNo,
          rule: spec.rule,
          message: spec.message,
        })
      }
    }
    if (/Access-Control-Allow-Origin['"]?\s+['"]?\*['"]?/iu.test(trimmed)) {
      hasWildcardOrigin = true
    }
    if (
      /Access-Control-Allow-Credentials['"]?\s+['"]?true['"]?/iu.test(trimmed)
    ) {
      credsLine = lineNo
    }
  }
  if (hasWildcardOrigin && credsLine > 0) {
    violations.push({
      file: relFile,
      line: credsLine,
      rule: 'nginx-wildcard-cors-credentials',
      message:
        'Never combine Access-Control-Allow-Origin * with Access-Control-Allow-Credentials true.',
    })
  }
  return violations
}

export function checkNginxConfig(rootDir = REPO_ROOT): NginxConfigSummary {
  const files = discoverTargetFiles(rootDir, {
    kind: 'exts',
    exts: ['.conf'],
    filter: name => name === 'nginx.conf' || name.endsWith('.nginx.conf'),
  })
  const violations: NginxViolation[] = []
  for (const rel of files) {
    violations.push(...checkNginxConfigText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles: files.length, violations }
}

export function runCheckNginxConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkNginxConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Nginx config check passed (${summary.checkedFiles} file(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file}:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Enforce Nginx config security (server_tokens off, TLSv1.2+, autoindex off, proxy_ssl_verify, safe CORS)',
  help: 'Usage: node check-nginx-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckNginxConfigCli, meta)
}
