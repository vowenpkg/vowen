#!/usr/bin/env node
/*
 * @file Test fixtures name FICTIONAL people, never a real maintainer.
 *
 *   A fixture asserting on a real login reads as a live account's behaviour
 *   rather than a stand-in, greps against real people, and commits a personal
 *   identifier to a public surface - the same objection `public-surface-hygiene`
 *   makes to a real customer or private repo name.
 *
 *   Three tiers. LOGIN: what counts as real is derived at run time from the
 *   checkout's own git identity, never written down, because a committed list
 *   of real logins would itself be the violation. So that tier is quiet on a
 *   machine whose git identity appears nowhere in the tests, and it is exactly
 *   the operator whose name would leak that it speaks to. PERSON NAME: a key
 *   that declares a human display name carries a fictional one. EMAIL: every
 *   address sits on a reserved domain, so it can never reach a real mailbox.
 *   The last two need no git identity and always run.
 *
 *   The corpus is clean, so every tracked test file gates and one finding
 *   fails the run.
 *
 *   Escape hatch, for a test whose SUBJECT is a real identity - the git-identity
 *   plumbing has to name one somewhere: `real-identity: allow` on the line,
 *   `real-identity: allow-file` anywhere in the file.
 *
 *   Usage: node .vowen/scripts/check/test-identities-are-fictional.mts
 *   [paths...] [--quiet]
 */

import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from './debug.mts'
import { normalizePath } from './shared/paths.mts'

import {
  FICTIONAL_EMAIL_DOMAINS,
  FICTIONAL_PERSON_NAMES,
  IDENTITY_ALLOW_FILE,
  IDENTITY_ALLOW_LINE,
  IDENTITY_FIX,
  identityCandidates,
  scanRealIdentities,
} from '../test-support/fictional-identities.mts'
import type { IdentityFinding } from '../test-support/fictional-identities.mts'
import { gitSync } from '../git/exec.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'
import { collectTestFiles } from './fixture-names-are-descriptive.mts'

const logger = getScriptLogger()

/**
 * The checkout's git identity, as raw strings for {@link identityCandidates}
 * to reduce.
 *
 * Read from git rather than the environment so it reflects the identity this
 * checkout actually commits under, which is the one that would leak.
 */
export function gitIdentityValues(repoRoot: string): string[] {
  const values: string[] = []
  const keys = ['user.name', 'user.email']
  for (let i = 0, { length } = keys; i < length; i += 1) {
    const result = gitSync(['config', '--get', keys[i]!], { cwd: repoRoot })
    if (result.status === 0) {
      const { stdout } = result
      values.push(typeof stdout === 'string' ? stdout : String(stdout))
    }
  }
  return values
}

/**
 * Keys that declare a HUMAN display name, so their value is read as one.
 *
 * Deliberately narrow. A bare `name` is the key every package, rule, tool, and
 * fixture already uses, so matching it would turn the tier into noise; these
 * keys have no reading other than a person.
 *
 * `display_name` is NOT on the list for that reason. A tool, a package, and a
 * UI element all carry one - `displayName: 'Some Tool'` is two capitalised
 * words and satisfies the name shape, so including it made the tier fire on
 * an installer fixture that names no person at all.
 */
export const PERSON_NAME_KEY_RE =
  /(?:author_?name|committer_?name|full_?name|real_?name|user\.name)["'\]]*\s*[:=]\s*(["'`])([^"'`]+)\1/giu

/**
 * A value shaped like a person's name: two or more capitalised words, with an
 * optional middle initial. `Jane Doe` and `Ada B. Lovelace` match; `octocat`,
 * `example-user`, and `Vowen` do not.
 */
export const PERSON_NAME_SHAPE_RE =
  /^[A-Z][a-z]+(?: [A-Z]\.?)*(?: [A-Z][a-z]+)+$/u

// An email-shaped literal. The `@` is the cheap part; the DOMAIN is what
// tells an address apart from a version specifier (`lib@6.0.0`), a pinned
// action ref (`upload-sarif@c3`), or a scoped package. A "dot-joined labels"
// domain rule produced 2231 findings against this tree, nearly all of those.
//
//   [A-Za-z0-9]             local part opens alphanumeric, so `@example/mod`
//                           is not read as an address
//   [A-Za-z0-9._%+-]*       the rest of the local part
//   @                       the separator
//   (                       group 1, the whole domain
//     (?:[A-Za-z0-9-]+\.)+  dot-TERMINATED labels, so a dot is mandatory —
//                           this is what `c3` fails
//     [A-Za-z]{2,}          final label alphabetic, 2+ chars: a TLD. This is
//                           what `6.0.0` fails, its last label being numeric
//   )
//   (?![A-Za-z0-9.-])       nothing domain-ish may follow, so a match cannot
//                           stop early inside a longer run
export const EMAIL_RE =
  /[A-Za-z0-9][A-Za-z0-9._%+-]*@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})(?![A-Za-z0-9.-])/gu

/**
 * Every line of `content` a tier may look at.
 *
 * Applies both escape hatches once, so each tier honours the same markers
 * rather than re-deriving them.
 */
export function scannableIdentityLines(content: string): string[] {
  if (content.includes(IDENTITY_ALLOW_FILE)) {
    return []
  }
  return content.split(/\r?\n/)
}

/**
 * True when the `user@host` at `index` is a URL authority, not an address.
 *
 * The shape that matters is the scp-style git remote,
 * `git@github.com:owner/repo.git`, which is a HOST and a path - nobody mails
 * it. It accounted for 128 of the findings on this tree, every one a clone
 * URL in a fixture, and rewriting them would have broken the tests that parse
 * them. The other shape is a URL authority, `https://user@host/path`.
 *
 * The tell is the character right after the domain (`:` then a path, for scp)
 * or the two right before the local part (`//`, for a URL).
 */
export function isUrlAuthority(
  line: string,
  index: number,
  matched: string,
): boolean {
  if (line.slice(Math.max(0, index - 2), index) === '//') {
    return true
  }
  const after = line.slice(index + matched.length)
  // `:` followed by a path segment rather than a port number. A port would be
  // digits, and `user@host:8080` is still a URL authority anyway, so both
  // readings agree.
  return after.startsWith(':')
}

export function isLineStartFileReference(
  line: string,
  index: number,
  matched: string,
): boolean {
  if (!matched.startsWith('n@')) {
    return false
  }
  let backslashes = 0
  for (
    let before = index - 1;
    before >= 0 && line.charCodeAt(before) === 92 /* '\\' */;
    before -= 1
  ) {
    backslashes += 1
  }
  return backslashes % 2 === 1
}

/**
 * True when the captured domain is a version string or a dotted filename
 * rather than a host.
 *
 * The TLD rule in `EMAIL_RE` stops `isexe@4.0.0` but not
 * `patches/isexe@4.0.0.patch`, whose final label `patch` is alphabetic and
 * five characters. The tell is the labels BEFORE it: a real host does not
 * carry a run of purely numeric labels, and a version does nothing else.
 */
export function isVersionShapedDomain(domain: string): boolean {
  const labels = domain.split('.')
  // The final label is the TLD candidate; every label before it must look
  // like a hostname part, and an all-digit one does not.
  for (let i = 0, end = labels.length - 1; i < end; i += 1) {
    if (/^\d+$/u.test(labels[i]!)) {
      return true
    }
  }
  return false
}

/**
 * True when `domain` is one of the reserved domains, or a subdomain of one.
 *
 * A subdomain of a reserved domain is itself unregistrable, so
 * `mail.example.com` is as safe as `example.com`.
 */
export function isReservedEmailDomain(domain: string): boolean {
  const lower = domain.toLowerCase()
  for (let i = 0, { length } = FICTIONAL_EMAIL_DOMAINS; i < length; i += 1) {
    const reserved = FICTIONAL_EMAIL_DOMAINS[i]!
    if (lower === reserved || lower.endsWith(`.${reserved}`)) {
      return true
    }
  }
  return false
}

/**
 * The lines declaring a person name that is not one of the fictional set.
 *
 * The finding carries the KEY, never the name: printing the name into CI output
 * is the leak the gate exists to stop.
 */
export function scanPersonNames(content: string): IdentityFinding[] {
  PERSON_NAME_KEY_RE.lastIndex = 0
  if (!PERSON_NAME_KEY_RE.test(content)) {
    return []
  }
  const findings: IdentityFinding[] = []
  const lines = scannableIdentityLines(content)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (line.includes(IDENTITY_ALLOW_LINE)) {
      continue
    }
    PERSON_NAME_KEY_RE.lastIndex = 0
    let match = PERSON_NAME_KEY_RE.exec(line)
    while (match) {
      const value = match[2]!.trim()
      if (
        PERSON_NAME_SHAPE_RE.test(value) &&
        !FICTIONAL_PERSON_NAMES.includes(value)
      ) {
        findings.push({
          identity: 'person-name',
          line: line.trim(),
          lineNumber: i + 1,
        })
        break
      }
      match = PERSON_NAME_KEY_RE.exec(line)
    }
  }
  return findings
}

/**
 * The lines carrying an email address outside the reserved domains.
 *
 * One finding per line, so a fixture holding several addresses reads as one
 * place to fix rather than a pile.
 */
export function scanEmailDomains(content: string): IdentityFinding[] {
  if (!content.includes('@')) {
    return []
  }
  const findings: IdentityFinding[] = []
  const lines = scannableIdentityLines(content)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (!line.includes('@') || line.includes(IDENTITY_ALLOW_LINE)) {
      continue
    }
    EMAIL_RE.lastIndex = 0
    let match = EMAIL_RE.exec(line)
    while (match) {
      const domain = match[1]!
      if (
        !isReservedEmailDomain(domain) &&
        !isVersionShapedDomain(domain) &&
        !isLineStartFileReference(line, match.index, match[0]) &&
        !isUrlAuthority(line, match.index, match[0])
      ) {
        findings.push({
          identity: 'email-domain',
          line: line.trim(),
          lineNumber: i + 1,
        })
        break
      }
      match = EMAIL_RE.exec(line)
    }
  }
  return findings
}

export interface IdentityScanResult {
  readonly report: string[]
}

/**
 * Scan `files` for `identities`, rendering one report line per finding.
 */
export function scanFilesForRealIdentities(
  repoRoot: string,
  files: readonly string[],
  identities: readonly string[],
): IdentityScanResult {
  const report: string[] = []
  for (let i = 0, { length } = files; i < length; i += 1) {
    const rel = files[i]!
    let content: string
    try {
      content = readFileSync(path.join(repoRoot, rel), 'utf8')
    } catch {
      continue
    }
    const tiers: Array<[IdentityFinding[], string]> = [
      [scanRealIdentities(content, identities), 'names a real identity'],
      [scanPersonNames(content), 'names a real person, not a fictional one'],
      [scanEmailDomains(content), 'mails a domain that is not reserved'],
    ]
    const findings = tiers.flatMap(([hits]) => hits)
    if (!findings.length) {
      continue
    }
    for (let t = 0, { length: tlen } = tiers; t < tlen; t += 1) {
      const { 0: hits, 1: reason } = tiers[t]!
      for (let j = 0, { length: flen } = hits; j < flen; j += 1) {
        // The identity itself is NOT recorded. Printing it into CI output is
        // the leak this check exists to stop; the file and line locate it.
        report.push(`${rel}:${hits[j]!.lineNumber} — ${reason}, not a fixture`)
      }
    }
  }
  return { report }
}

export function main(): number {
  const paths = getScriptArgs().filter(a => !a.startsWith('-'))
  const quiet = process.argv.includes('--quiet')
  const identities = identityCandidates(gitIdentityValues(REPO_ROOT))
  if (!identities.length && !quiet) {
    // The login tier has nothing derivable to look for. Saying so keeps the
    // success line from reading as "no fixture names the operator" when that
    // comparison never happened. The name and email tiers still run: neither
    // depends on the checkout's git identity.
    logger.info(
      '[test-identities-are-fictional] no git identity to compare against, so only the name and email tiers ran.',
    )
  }
  const scope = paths.length
    ? paths.map(p => normalizePath(p)).toSorted()
    : collectTestFiles(REPO_ROOT)
  const result = scanFilesForRealIdentities(REPO_ROOT, scope, identities)
  if (result.report.length) {
    logger.fail(
      '[test-identities-are-fictional] test fixtures name a real identity:',
    )
    logger.group()
    for (let i = 0, { length } = result.report; i < length; i += 1) {
      logger.error(result.report[i]!)
    }
    logger.error(IDENTITY_FIX)
    logger.error(
      `A test whose subject IS a real identity keeps it with '${IDENTITY_ALLOW_LINE}'.`,
    )
    logger.groupEnd()
    process.exitCode = 1
    return 1
  }
  if (!quiet) {
    debugNs(
      'vowen:check',
      '[test-identities-are-fictional] every test fixture names a fictional identity.',
    )
  }
  return 0
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
const SCRIPT_META: ScriptMeta = {
  describe:
    'checks test fixtures name fictional logins, fictional people, and reserved email domains',
  help: `Usage: node .vowen/scripts/check/test-identities-are-fictional.mts [paths...] [flags]
  --quiet  suppress the success line`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
