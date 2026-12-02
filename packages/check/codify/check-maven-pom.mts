#!/usr/bin/env node
/**
 * @file Enforce Java Maven (`pom.xml`) supply-chain hygiene: forbid plaintext
 *   `http://` repository URLs, floating `<version>LATEST</version>` /
 *   `RELEASE` dependencies, `<checksumPolicy>ignore</checksumPolicy>`, and
 *   `<allowInsecureProtocol>true</allowInsecureProtocol>`.
 */

import { defineLineChecker } from './rule-engine.mts'
import type { LineCheckSummary, LineRuleViolation } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type MavenPomRule =
  | 'maven-plaintext-repo-url'
  | 'maven-floating-version'
  | 'maven-checksum-policy-ignore'
  | 'maven-insecure-protocol'

export type MavenPomViolation = LineRuleViolation<MavenPomRule>
export type MavenPomSummary = LineCheckSummary<MavenPomRule>

const checker = defineLineChecker<MavenPomRule>({
  id: 'maven-pom',
  label: 'Maven pom.xml',
  commentStyle: 'xml',
  target: { kind: 'names', names: new Set(['pom.xml']) },
  rules: [
    {
      rule: 'maven-plaintext-repo-url',
      re: /<url>\s*http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]|maven\.apache\.org\/POM))[^<]+<\/url>/iu,
      message: 'Maven repository/project URLs must use https://.',
    },
    {
      rule: 'maven-floating-version',
      re: /<version>\s*(?:LATEST|RELEASE)\s*<\/version>/u,
      message:
        'Pin explicit Maven dependency/plugin versions instead of LATEST or RELEASE.',
    },
    {
      rule: 'maven-checksum-policy-ignore',
      re: /<checksumPolicy>\s*ignore\s*<\/checksumPolicy>/iu,
      message:
        'Never set <checksumPolicy>ignore</checksumPolicy> in Maven repositories.',
    },
    {
      rule: 'maven-insecure-protocol',
      re: /<allowInsecureProtocol>\s*true\s*<\/allowInsecureProtocol>/iu,
      message:
        'Do not enable <allowInsecureProtocol>true</allowInsecureProtocol> in pom.xml.',
    },
  ],
})

export const checkMavenPomText = checker.checkText
export const checkMavenPom = checker.check
export const runCheckMavenPomCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce Maven pom.xml supply-chain hygiene (HTTPS repos, pinned versions, checksum verification)',
  help: 'Usage: node check-maven-pom.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckMavenPomCli, meta)
}
