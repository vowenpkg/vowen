#!/usr/bin/env node
/**
 * @file Enforce Vite / Webpack dev & build configuration security hygiene:
 *   forbid `fs.strict: false`, `allowedHosts: true`, `proxy` `secure: false`,
 *   `eval` devtool sourcemaps, and `NODE_TLS_REJECT_UNAUTHORIZED`.
 */

import { defineLineChecker } from './rule-engine.mts'
import type { LineCheckSummary, LineRuleViolation } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type ViteConfigRule =
  | 'bundler-fs-strict-disabled'
  | 'bundler-allowed-hosts-wildcard'
  | 'bundler-proxy-tls-disabled'
  | 'bundler-eval-devtool'
  | 'bundler-tls-env-disabled'

export type ViteConfigViolation = LineRuleViolation<ViteConfigRule>
export type ViteConfigSummary = LineCheckSummary<ViteConfigRule>

const checker = defineLineChecker<ViteConfigRule>({
  id: 'vite-config',
  label: 'Vite/Webpack config',
  commentStyle: 'slash',
  target: {
    kind: 'root-match',
    pattern: /^(?:vite|webpack)(?:\.[^.]+)*\.config\.(?:mts|ts|mjs|js|cjs)$/u,
  },
  rules: [
    {
      rule: 'bundler-fs-strict-disabled',
      re: /\bstrict\s*:\s*false\b/u,
      message:
        'Keep server.fs.strict enabled in Vite config to prevent path traversal.',
    },
    {
      rule: 'bundler-allowed-hosts-wildcard',
      re: /\ballowedHosts\s*:\s*(?:true|['"]all['"])\b/u,
      message:
        'Do not set allowedHosts: true or "all"; specify explicit trusted hostnames.',
    },
    {
      rule: 'bundler-proxy-tls-disabled',
      re: /\bsecure\s*:\s*false\b/u,
      message: 'Keep proxy TLS verification enabled (secure: true).',
    },
    {
      rule: 'bundler-eval-devtool',
      re: /\bdevtool\s*:\s*['"][^'"]*eval[^'"]*['"]/u,
      message:
        'Avoid eval-based devtool sourcemaps that require unsafe-eval CSP.',
    },
    {
      rule: 'bundler-tls-env-disabled',
      re: /\bNODE_TLS_REJECT_UNAUTHORIZED\b/u,
      message:
        'Never disable NODE_TLS_REJECT_UNAUTHORIZED in Vite/Webpack configs.',
    },
  ],
})

export const checkViteConfigText = checker.checkText
export const checkViteConfig = checker.check
export const runCheckViteConfigCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce Vite/Webpack config security (fs.strict, allowedHosts, proxy TLS, non-eval devtool)',
  help: 'Usage: node check-vite-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckViteConfigCli, meta)
}
