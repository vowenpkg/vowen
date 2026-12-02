#!/usr/bin/env node
/**
 * @file Enforce Astro (`astro.config.*`) and SvelteKit (`svelte.config.*`)
 *   security hygiene: forbid disabling CSRF origin checks (`checkOrigin:
 *   false`), `'unsafe-eval'` CSP directives, wildcard `allowedDomains` (`'*'`),
 *   and `NODE_TLS_REJECT_UNAUTHORIZED`.
 */

import { defineLineChecker } from './rule-engine.mts'
import type { LineCheckSummary, LineRuleViolation } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type AstroSvelteRule =
  | 'framework-csrf-disabled'
  | 'framework-unsafe-eval-csp'
  | 'framework-wildcard-allowed-domain'
  | 'framework-tls-disabled'

export type AstroSvelteViolation = LineRuleViolation<AstroSvelteRule>
export type AstroSvelteSummary = LineCheckSummary<AstroSvelteRule>

const checker = defineLineChecker<AstroSvelteRule>({
  id: 'astro-svelte-config',
  label: 'Astro/SvelteKit config',
  commentStyle: 'slash',
  target: {
    kind: 'root-match',
    pattern: /^(?:astro|svelte)\.config\.(?:js|mjs|cjs|ts|mts)$/u,
  },
  rules: [
    {
      rule: 'framework-csrf-disabled',
      re: /\bcheckOrigin\s*:\s*false\b/u,
      message:
        'Keep CSRF origin validation (checkOrigin: true) enabled in Astro/SvelteKit.',
    },
    {
      rule: 'framework-unsafe-eval-csp',
      re: /['"]unsafe-eval['"]/u,
      message: 'Avoid unsafe-eval in Astro/SvelteKit CSP configuration.',
    },
    {
      rule: 'framework-wildcard-allowed-domain',
      re: /\b(?:hostname|domain)\s*:\s*['"]\*\*?['"]/u,
      message:
        'Avoid wildcard "*"/"**" remote domains in Astro/SvelteKit config.',
    },
    {
      rule: 'framework-tls-disabled',
      re: /\bNODE_TLS_REJECT_UNAUTHORIZED\b/u,
      message:
        'Never disable NODE_TLS_REJECT_UNAUTHORIZED in framework configs.',
    },
  ],
})

export const checkAstroSvelteText = checker.checkText
export const checkAstroSvelteConfig = checker.check
export const runCheckAstroSvelteConfigCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce Astro/SvelteKit config security (CSRF checkOrigin, CSP, scoped remote domains, TLS)',
  help: 'Usage: node check-astro-svelte-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckAstroSvelteConfigCli, meta)
}
