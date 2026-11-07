// Credential storage shares pending prompts and blocks real test-runner reads.

import { readFileSync } from 'node:fs'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'
import { globSync } from '@fleet/lib-stable/globs/match'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { REPO_ROOT } from '../paths.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * Approved native credential boundaries.
 */
export const SANCTIONED_READER = 'scripts/vowen/auth/keychain/store.mts'
export const SANCTIONED_WRITER = 'scripts/vowen/auth/keychain/write.mts'
export const KEEL_BIOMETRIC_WRITER = 'scripts/vowen/auth/vowen/keychain.mts'
export const GH_CAPTURE_READER = 'scripts/vowen/auth/capture/gh-keyring.mts'
export const GIT_CAPTURE_READER =
  'scripts/vowen/auth/capture/keychain-sources.mts'

/**
 * What a keychain read looks like in source.
 */
export const KEYCHAIN_READ = '@fleet/lib-stable/secrets/keychain'
export const KEYCHAIN_MACOS = '@fleet/lib-stable/secrets/macos'
export const KEYCHAIN_ADDON = '@fleet/lib-stable/secrets/addon'

/**
 * The escape a sanctioned reader must carry.
 */
export const TEST_ESCAPE = "getEnvValue('VITEST')"

/**
 * This checker's own path, which it must not flag.
 */
export const SELF_PATH = 'scripts/vowen/check/keychain-reads-are-test-safe.mts'

export interface KeychainFinding {
  readonly file: string
  readonly reason: string
}

/**
 * Every file that reads the keychain outside the sanctioned helper.
 */
export function findKeychainReads(
  files: readonly string[],
  read: (file: string) => string,
): KeychainFinding[] {
  const findings: KeychainFinding[] = []
  for (let i = 0, { length } = files; i < length; i += 1) {
    findings.push(...findKeychainReadsInFile(files[i]!, read))
  }
  return findings
}

function findKeychainReadsInFile(
  file: string,
  read: (file: string) => string,
): KeychainFinding[] {
  const normalized = normalizePath(file)
  // This checker names the pattern it hunts, so scanning itself always matches.
  if (normalized.endsWith(SELF_PATH)) {
    return []
  }
  const text = read(file)
  const rules = keychainReadRules(normalized, text)
  const findings: KeychainFinding[] = rules
    .filter(rule => rule.matches && rule.reason !== '')
    .map(rule => ({ __proto__: null, file: normalized, reason: rule.reason }))
  findings.push(...findKeychainBoundaryFailures(normalized, text, rules))
  if (hasOnePasswordRead(text) && !/\bwithOnePasswordRead\s*\(/u.test(text)) {
    findings.push({
      file: normalized,
      reason:
        'calls 1Password outside the shared pending request adapter. Fix: use withOnePasswordRead.',
    })
  }
  return findings
}

// Match executable op calls, including injected runners; exclude argv literals.
function hasOnePasswordRead(text: string): boolean {
  return (
    /\(\s*['"]op['"]\s*,/u.test(text) ||
    /\bauthorizeOnePasswordTerminal\s*\(/u.test(text)
  )
}

interface KeychainReadRule {
  readonly name: string
  readonly matches: boolean
  readonly reason: string
}

function keychainReadRules(
  normalized: string,
  text: string,
): KeychainReadRule[] {
  const isStore = normalized.endsWith(SANCTIONED_READER)
  const isWriter = normalized.endsWith(SANCTIONED_WRITER)
  const isKeelWriter = normalized.endsWith(KEEL_BIOMETRIC_WRITER)
  const isGhCapture = normalized.endsWith(GH_CAPTURE_READER)
  const isGitCapture = normalized.endsWith(GIT_CAPTURE_READER)
  const keychainImport =
    hasImport(text, KEYCHAIN_READ) || hasImport(text, KEYCHAIN_MACOS)
  const addonImport = hasImport(text, KEYCHAIN_ADDON)
  const directRead = hasKeychainPasswordRead(text)
  const directWrite = hasKeychainWrite(text)
  const directDelete = hasKeychainDelete(text)
  const ghTokenRead = hasGhTokenRead(text)
  const gitCredentialRead = hasGitCredentialRead(text)
  return [
    {
      name: 'backend-import',
      matches: keychainImport && !isStore,
      reason: `imports a Keychain backend outside the shared store. Fix: import from ${SANCTIONED_READER}.`,
    },
    {
      name: 'addon-import',
      matches: addonImport && !isKeelWriter,
      reason: `imports the native biometric addon outside ${KEEL_BIOMETRIC_WRITER}.`,
    },
    {
      name: 'password-read',
      matches: directRead && !isStore,
      reason: `runs a native Keychain password read outside ${SANCTIONED_READER}.`,
    },
    {
      name: 'password-write',
      matches: directWrite && !isWriter,
      reason: `runs a native Keychain write outside ${SANCTIONED_WRITER}.`,
    },
    {
      name: 'password-delete',
      matches: directDelete && !isStore,
      reason: `runs a native Keychain delete outside ${SANCTIONED_READER}.`,
    },
    {
      name: 'gh-token-read',
      matches: ghTokenRead && !isGhCapture,
      reason: `reads the native gh token outside ${GH_CAPTURE_READER}.`,
    },
    {
      name: 'git-credential-read',
      matches: gitCredentialRead && !isGitCapture,
      reason: `reads a native Git credential outside ${GIT_CAPTURE_READER}.`,
    },
    {
      name: 'store-boundary',
      matches: isStore && keychainImport,
      reason: '',
    },
    {
      name: 'writer-boundary',
      matches: (isWriter && directWrite) || (isKeelWriter && addonImport),
      reason: '',
    },
    {
      name: 'gh-capture-boundary',
      matches: isGhCapture && ghTokenRead,
      reason: '',
    },
    {
      name: 'git-capture-boundary',
      matches: isGitCapture && gitCredentialRead,
      reason: '',
    },
  ]
}

function findKeychainBoundaryFailures(
  file: string,
  text: string,
  rules: readonly KeychainReadRule[],
): KeychainFinding[] {
  const store = rules.find(rule => rule.name === 'store-boundary')
  const writer = rules.find(rule => rule.name === 'writer-boundary')
  const ghCapture = rules.find(rule => rule.name === 'gh-capture-boundary')
  const gitCapture = rules.find(rule => rule.name === 'git-capture-boundary')
  const findings: KeychainFinding[] = []
  if (
    store?.matches &&
    (!text.includes(TEST_ESCAPE) ||
      !hasPromptGuard(text) ||
      !hasStoreReadGuard(text))
  ) {
    findings.push({
      file,
      reason: `is the shared store but lost its test escape or prompt coordinator. Saw no ${TEST_ESCAPE}, withCredentialKeychainRead, and withCredentialKeychainPrompt guards.`,
    })
  }
  if (writer?.matches && !hasPromptGuard(text)) {
    findings.push({
      file,
      reason: 'writes the Keychain without the shared prompt coordinator.',
    })
  }
  if (ghCapture?.matches && !hasSharedReadGuard(text)) {
    findings.push({
      file,
      reason: 'reads gh credentials without the shared read coordinator.',
    })
  }
  if (gitCapture?.matches && !hasSharedReadGuard(text)) {
    findings.push({
      file,
      reason: 'reads Git credentials without the shared read coordinator.',
    })
  }
  return findings
}

function hasImport(text: string, moduleName: string): boolean {
  const escaped = moduleName.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  return new RegExp(
    `(?:\\bfrom\\s*|\\bimport\\s*(?:\\(\\s*)?)['"]${escaped}['"]`,
    'u',
  ).test(text)
}

// Matches a native `security find-generic-password ... -w` argument list.
function hasKeychainPasswordRead(text: string): boolean {
  return /\[\s*['"]find-generic-password['"][\s\S]{0,240}?['"]-w['"]/u.test(
    text,
  )
}

// Matches native add-generic-password command construction or argv entries.
function hasKeychainWrite(text: string): boolean {
  return (
    /\bcommand\s*=\s*`add-generic-password\b/u.test(text) ||
    /\[\s*['"]add-generic-password['"]/u.test(text)
  )
}

// Matches native delete-generic-password argv entries.
function hasKeychainDelete(text: string): boolean {
  return /\[\s*['"]delete-generic-password['"]/u.test(text)
}

// Matches the gh auth token argv pair used to read a native GitHub token.
function hasGhTokenRead(text: string): boolean {
  return /\[\s*['"]auth['"]\s*,\s*['"]token['"]/u.test(text)
}

// Matches the Git credential fill argv pair used to read a native credential.
function hasGitCredentialRead(text: string): boolean {
  return /['"]credential['"]\s*,\s*['"]fill['"]/u.test(text)
}

// Matches imports and the keyed read call that wraps native credential access.
function hasSharedReadGuard(text: string): boolean {
  return (
    /from\s*['"][^'"]*keychain\/store\.mts['"]/u.test(text) &&
    /from\s*['"][^'"]*keychain-prompt\.mts['"]/u.test(text) &&
    /withCredentialKeychainRead\s*\(\s*credentialKeychainReadKey\s*\(/u.test(
      text,
    )
  )
}

function hasPromptGuard(text: string): boolean {
  // Matches a call to the shared Keychain prompt coordinator.
  return /withCredentialKeychainPrompt\s*\(/u.test(text)
}

function hasStoreReadGuard(text: string): boolean {
  // Matches the shared store's keyed read coordination call.
  return /withCredentialKeychainRead\s*\(\s*credentialKeychainReadKey\s*\(/u.test(
    text,
  )
}

export async function main(): Promise<number> {
  const quiet = process.argv.includes('--quiet')
  const files = globSync(
    [
      'scripts/vowen/**/*.mts',
      'scripts/repo/**/*.mts',
      'template/base/universal/scripts/vowen/**/*.mts',
    ],
    {
      absolute: true,
      cwd: REPO_ROOT,
    },
  )
  const findings = findKeychainReads(files, file => readFileSync(file, 'utf8'))
  if (findings.length > 0) {
    for (const finding of findings) {
      logger.fail(`${finding.file}: ${finding.reason}`)
    }
    return 1
  }
  if (!quiet) {
    debugNs(
      'keel:check',
      'Native credential reads use approved shared prompt coordination.',
    )
  }
  return 0
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'checks that native credential reads use approved shared prompt coordination',
  help: `Usage: node scripts/vowen/check/keychain-reads-are-test-safe.mts [--quiet]

  --quiet   report only failures

Credential reads can show an OS prompt. Under a test runner, they can block,
time out, and fail. Native reads must use approved shared prompt coordination.
The shared store at ${SANCTIONED_READER} checks ${TEST_ESCAPE} before secret reads.`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
