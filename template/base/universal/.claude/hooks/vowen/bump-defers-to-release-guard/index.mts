#!/usr/bin/env node
// Claude Code PreToolUse hook — bump-defers-to-release-guard.
//
// Blocks a version bump outside the release workflow, in either vector:
//   - a `bump.mts` WRITE run (no --dry-run) or an `npm|pnpm|yarn version <arg>`
//     mutation (Bash), or
//   - a MANUAL Edit/Write to package.json's `version` field, or a CHANGELOG.md
//     release entry.
// Both are the same anti-pattern: the release workflow (npm-publish.mts --bump)
// OWNS the version bump + CHANGELOG. Prepping them by hand BEFORE triggering the
// release skips versions — package.json pre-bumped to 1.4.3, then the workflow
// bumped 1.4.3 → 1.4.4, so 1.4.3 was never published. The VERSION is the user's
// decision; derived bumps are patch/minor, patch default, MAJOR never derived.
//
// The sanctioned flow: the RELEASE SCRIPT owns the bump — it derives the
// version + CHANGELOG. To name the TARGET without a real bump, set a
// `-prerelease` hint (`X.Y.Z-prerelease` in package.json / Cargo.toml) — that
// write is ALLOWED here, and committedVersionHint() then pre-authorizes the
// release tooling's finalize, no version-naming, no bypass. Evidence-gathering
// `bump.mts --dry-run` is always allowed. A direct hand-bump (bump.mts write /
// `npm version <arg>` / a manual non-prerelease version edit) still needs
// `Allow release-bump bypass`; a MAJOR hand-bump additionally requires `Allow major-bump
// bypass`. In CI, major happens only when a human selected it on the
// workflow_dispatch form, this hook never runs there.
//
// This guard exists because an agent once decided a major bump from
// export-surface evidence, authored a synthetic `refactor!:` commit to steer
// the CHANGELOG generator, and ran the bump, all unilaterally.

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { parseVersion } from '@fleet/lib-stable/versions/parse'

import { block, defineHook, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import { readFilePath, readWriteContent } from '../_shared/payload.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import { commandsFor } from '../_shared/shell-command.mts'
import { bypassPhrasePresent } from '../_shared/transcript.mts'
import { verdictLine } from '../_shared/verdict.mts'
import {
  changelogFragmentsPath,
  resolveProjectPath,
} from '../_shared/paths.mts'

// True when a version string carries the `-prerelease` hint tag.
function isPrereleaseHint(version: string | undefined): boolean {
  return (
    typeof version === 'string' &&
    parseVersion(version)?.prerelease.join('.') === 'prerelease'
  )
}

/**
 * The initial release exception: a private package at 0.0.0 may be bumped to
 * 0.1.0 without the user naming the version. 0.0.0 → 0.1.0 is deterministic
 * — it is the keel's convention for a first release, not a decision that
 * could go another way. After 0.1.0 ships, the user names every version.
 *
 * A monorepo unified version overrides this: if the repo's version is not
 * 0.0.0 (it carries a workspace versionSource), the unified version wins and
 * this exception does not apply.
 */
export function isInitialReleaseBump(): boolean {
  try {
    const pkgPath = resolveProjectPath('package.json')
    if (!existsSync(pkgPath)) {
      return false
    }
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      version?: string | undefined
    }
    return pkg.version === '0.0.0'
  } catch {
    return false
  }
}

// The `-prerelease` hint for a cargo repo, which carries its version in
// Cargo.toml, not package.json: a workspace repo pins it under
// `[workspace.package]`, a single-crate repo under a member's `[package]`
// (`version.workspace = true` members defer to the workspace pin). Exported for
// tests — takes the project dir so it needs no env.
export function cargoVersionHint(dir: string): boolean {
  try {
    const rootToml = readFileSync(path.join(dir, 'Cargo.toml'), 'utf8')
    const wsVersion = rootToml.match(
      /\[workspace\.package\][^[]*?\nversion\s*=\s*"([^"]+)"/,
    )?.[1]
    if (isPrereleaseHint(wsVersion)) {
      return true
    }
  } catch {}
  let members: string[]
  try {
    members = readdirSync(path.join(dir, 'crates'))
  } catch {
    return false
  }
  for (let i = 0, { length } = members; i < length; i += 1) {
    let toml: string
    try {
      toml = readFileSync(
        path.join(dir, 'crates', members[i]!, 'Cargo.toml'),
        'utf8',
      )
    } catch {
      continue
    }
    const pkgVersion = toml.match(
      /\[package\][^[]*?\nversion\s*=\s*"([^"]+)"/,
    )?.[1]
    if (isPrereleaseHint(pkgVersion)) {
      return true
    }
  }
  return false
}

// The `-prerelease` hint carried by a WORKSPACE MEMBER manifest — a
// member-anchored release keeps the root private/plain while the shipping
// package names the target (`packages/npm/@scope/pkg` at `X.Y.Z-prerelease`).
// Walks the pnpm-workspace `packages:` globs one directory level per `*`
// segment (prefix+suffix match, so `@*` scope segments expand), bounded so a
// pathological workspace cannot stall the hook. Exported for tests.
export function workspaceMemberVersionHint(dir: string): boolean {
  let workspaceYaml: string
  try {
    workspaceYaml = readFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'utf8')
  } catch {
    return false
  }
  const globs = parseWorkspacePackageGlobs(workspaceYaml)
  // One budget for the whole walk, so a pathological workspace cannot stall
  // the hook by spreading its fan-out across many globs.
  const budget = { remaining: WORKSPACE_WALK_BUDGET }
  for (let i = 0, { length } = globs; i < length; i += 1) {
    const glob = globs[i]!
    if (glob.startsWith('!')) {
      continue
    }
    const memberDirs = expandWorkspaceGlob(dir, glob, budget)
    if (!memberDirs) {
      // Budget exhausted mid-walk — stop rather than keep reading.
      return false
    }
    if (memberManifestVersionHint(memberDirs)) {
      return true
    }
  }
  return false
}

// Directory reads allowed per `workspaceMemberVersionHint` call.
const WORKSPACE_WALK_BUDGET = 500

/**
 * The `packages:` glob list from a pnpm-workspace YAML, in file order. Reads
 * the one block by hand: the hook cannot afford a YAML parser.
 */
function parseWorkspacePackageGlobs(workspaceYaml: string): string[] {
  const globs: string[] = []
  let inPackages = false
  const lines = workspaceYaml.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (/^packages:\s*$/.test(line)) {
      inPackages = true
      continue
    }
    if (inPackages) {
      const item = /^\s+-\s+['"]?([^'"#]+?)['"]?\s*$/.exec(line)
      if (item) {
        globs.push(item[1]!)
        continue
      }
      if (!/^\s*(#|$)/.test(line)) {
        inPackages = false
      }
    }
  }
  return globs
}

/**
 * The directories one workspace glob expands to, one directory level per `*`
 * segment (prefix+suffix match, so `@*` scope segments expand). `undefined`
 * when the shared walk budget ran out.
 */
function expandWorkspaceGlob(
  root: string,
  glob: string,
  budget: { remaining: number },
): string[] | undefined {
  let dirs = [root]
  const segments = glob.split('/').filter(Boolean)
  for (
    let j = 0, { length: segmentLength } = segments;
    j < segmentLength;
    j += 1
  ) {
    const segment = segments[j]!
    const next: string[] = []
    for (let k = 0, { length: dirLength } = dirs; k < dirLength; k += 1) {
      const parent = dirs[k]!
      if (budget.remaining <= 0) {
        return undefined
      }
      if (!segment.includes('*')) {
        next.push(path.join(parent, segment))
        budget.remaining -= 1
        continue
      }
      const star = segment.indexOf('*')
      const prefix = segment.slice(0, star)
      const suffix = segment.slice(star + 1)
      let names: string[]
      try {
        names = readdirSync(parent)
      } catch {
        continue
      }
      for (let m = 0, { length: nameLength } = names; m < nameLength; m += 1) {
        const name = names[m]!
        if (
          name.length >= prefix.length + suffix.length &&
          name.startsWith(prefix) &&
          name.endsWith(suffix)
        ) {
          next.push(path.join(parent, name))
          budget.remaining -= 1
        }
      }
    }
    dirs = next
  }
  return dirs
}

/**
 * True when any member manifest carries the `-prerelease` version hint.
 * A missing or unreadable manifest is not a hint.
 */
function memberManifestVersionHint(memberDirs: readonly string[]): boolean {
  for (let i = 0, { length } = memberDirs; i < length; i += 1) {
    try {
      const manifest = JSON.parse(
        readFileSync(path.join(memberDirs[i]!, 'package.json'), 'utf8'),
      ) as { version?: string | undefined }
      if (isPrereleaseHint(manifest.version)) {
        return true
      }
    } catch {}
  }
  return false
}

// True when the checked-out tree carries a `-prerelease` version hint
// (`X.Y.Z-prerelease`) — in package.json (npm), Cargo.toml (cargo), or a
// workspace member manifest. The human wrote the release target into the
// tree, so a non-major bump that consumes it is already user-authorized.
export function committedVersionHint(): boolean {
  const dir = resolveProjectPath()
  try {
    const pkg = JSON.parse(
      readFileSync(path.join(dir, 'package.json'), 'utf8'),
    ) as {
      version?: string | undefined
    }
    if (isPrereleaseHint(pkg.version)) {
      return true
    }
  } catch {}
  return cargoVersionHint(dir) || workspaceMemberVersionHint(dir)
}

const BYPASS_PHRASE = 'Allow release-bump bypass'
const MAJOR_BYPASS_PHRASE = 'Allow major-bump bypass'
// Separate from the bump phrases on purpose. Consolidating or tidying a
// CHANGELOG is a real, occasional task, and it is not a release decision —
// making the operator type a phrase about version bumps to do it teaches
// them the guard is noise.
const CHANGELOG_BYPASS_PHRASE = 'Allow changelog-edit bypass'

// Version-mutating package-manager binaries: `<binary> version <arg>` writes
// package.json (a bare `npm version` only prints and passes untouched).
const PM_BINARIES: readonly string[] = ['npm', 'pnpm', 'yarn']

// npm-version bump keywords that produce a MAJOR.
const MAJOR_ARGS: readonly string[] = ['major', 'premajor']

// Pre-flight skip set: the dispatcher only imports this guard when the raw
// payload contains one of these substrings.
export const triggers: readonly string[] = [
  'CHANGELOG',
  'bump.mts',
  'npm version',
  'package.json',
  'pnpm version',
  'yarn version',
]

export interface BumpViolation {
  readonly invocation: string
  readonly major: boolean
  // `changelog` writes get their own verdict: a CHANGELOG.md edit is not
  // always a version bump (a rebase conflict resolution, a typo fix, a
  // whitespace tidy are all edits near a release heading), and telling the
  // operator to name a release TARGET when they were fixing a blank line
  // sends them somewhere unrelated. Same guard, different exit.
  readonly kind: 'bump' | 'changelog'
}

// The offending invocation, or undefined when the command is clean. A
// `bump.mts` run only counts as a WRITE run without `--dry-run`; a
// package-manager `version` subcommand only counts with a mutation argument.
export function commandBumpViolation(
  command: string,
): BumpViolation | undefined {
  for (const cmd of commandsFor(command, 'node')) {
    // The release bump script is the `bump.mts` FILE — match it on a path-
    // segment boundary (`lockstep/auto-bump.mts`, the upstream pin bumper the
    // updating-lockstep skill drives, shares the raw suffix but is a
    // different surface with its own commit flow), and ONLY in the script
    // position, the first non-flag arg: a bump.mts path appearing later in
    // argv is another script's TARGET (`node lint.mts .../bump.mts`), not a
    // bump run.
    const scriptArg = cmd.args.find(a => !a.startsWith('-'))
    const script =
      scriptArg !== undefined &&
      (normalizePath(scriptArg) === 'bump.mts' ||
        normalizePath(scriptArg).endsWith('/bump.mts') ||
        normalizePath(scriptArg) === 'release/bump/run.mts' ||
        normalizePath(scriptArg).endsWith('/release/bump/run.mts'))
        ? scriptArg
        : undefined
    if (script && !cmd.args.includes('--dry-run')) {
      const releaseAs = cmd.args[cmd.args.indexOf('--release-as') + 1]
      return {
        invocation: `node ${script}`,
        kind: 'bump' as const,
        major:
          cmd.args.includes('--release-as') &&
          MAJOR_ARGS.includes(releaseAs ?? ''),
      }
    }
  }
  for (let i = 0, { length } = PM_BINARIES; i < length; i += 1) {
    const binary = PM_BINARIES[i]!
    const cmds = commandsFor(command, binary)
    for (let j = 0, { length: cmdLength } = cmds; j < cmdLength; j += 1) {
      const cmd = cmds[j]!
      if (cmd.args[0] === 'version' && cmd.args.length > 1) {
        return {
          invocation: `${binary} version`,
          kind: 'bump' as const,
          major: cmd.args.some(a => MAJOR_ARGS.includes(a)),
        }
      }
    }
  }
  return undefined
}

// The manual-edit vector of the SAME anti-pattern: hand-editing package.json's
// `version`, a pre-release bump, or writing a CHANGELOG release entry. The
// release workflow (npm-publish.mts --bump) owns BOTH — pre-bumping by hand is
// what skipped 1.4.3 (package.json pre-set to 1.4.3, then the workflow bumped
// 1.4.3 → 1.4.4, so 1.4.3 was never published). Compares the incoming version
// to the on-disk one, so a same-version edit, touching other keys, is clean.
export function manualBumpViolation(
  filePath: string,
  content: string | undefined,
): BumpViolation | undefined {
  if (!content) {
    return undefined
  }
  const base = path.basename(normalizePath(filePath))
  if (base === 'package.json') {
    const incoming = /"version"\s*:\s*"([^"]+)"/.exec(content)?.[1]
    if (!incoming) {
      return undefined
    }
    // Setting a `-prerelease` HINT (`X.Y.Z-prerelease`) is the sanctioned way to
    // name the release TARGET for the release script — not a real bump. The
    // release tooling consumes the hint and derives the final version +
    // CHANGELOG, and committedVersionHint() then pre-authorizes that finalize.
    // Blocking the hint-write forced the very "agent names a version" dance this
    // guard exists to avoid; the release script owns the actual bump.
    if (isPrereleaseHint(incoming)) {
      return undefined
    }
    let current: string | undefined
    try {
      current = (
        JSON.parse(readFileSync(filePath, 'utf8')) as {
          version?: string | undefined
        }
      ).version
    } catch {
      current = undefined
    }
    if (!current || current === incoming) {
      return undefined
    }
    const cur = parseVersion(current)
    const inc = parseVersion(incoming)
    return {
      invocation: `manual package.json version bump ${current} → ${incoming}`,
      kind: 'bump',
      major: !!(cur && inc && inc.major > cur.major),
    }
  }
  if (base === 'CHANGELOG.md') {
    // Any hand-write counts, not only one carrying a release heading. The
    // file is script-owned, so "I only touched the Unreleased section" and
    // "I only removed a blank line" are the same class of edit: the next
    // generator run owns that text either way. Matching on the release
    // heading alone also mis-fires on edits that merely sit NEXT to one.
    return {
      invocation: 'manual CHANGELOG.md edit',
      major: false,
      kind: 'changelog',
    }
  }
  return undefined
}

// Decide what, if anything, to block for a payload. Pure — the test drives
// it directly. A Bash command bump OR a manual Edit/Write to package.json /
// CHANGELOG.md — both defer to the release workflow.
export function bumpViolation(
  payload: ToolCallPayload,
): BumpViolation | undefined {
  const tool = payload.tool_name
  if (tool === 'Edit' || tool === 'MultiEdit' || tool === 'Write') {
    const filePath = readFilePath(payload)
    return filePath
      ? manualBumpViolation(filePath, readWriteContent(payload))
      : undefined
  }
  if (tool !== 'Bash') {
    return undefined
  }
  const command = payload.tool_input?.command
  if (typeof command !== 'string') {
    return undefined
  }
  return commandBumpViolation(command)
}

// The CHANGELOG exit. Read-only by default: the release script owns the file,
// so a hand-write is either a fragment that belongs elsewhere or a deliberate
// consolidation. Both have an answer, and the message names whichever applies
// to THIS repo rather than listing options the operator has to filter.
export function changelogBlock(payload: ToolCallPayload): GuardResult {
  if (
    payload.transcript_path !== undefined &&
    bypassPhrasePresent(payload.transcript_path, CHANGELOG_BYPASS_PHRASE)
  ) {
    return undefined
  }
  const fragmentsPath = changelogFragmentsPath(resolveProjectPath())
  const fixLine = existsSync(fragmentsPath)
    ? 'fix: this repo uses news fragments - add a file under `changelog.d/` instead.'
    : 'fix: let the release script write it; name the target with a `X.Y.Z-prerelease` version hint between releases.'
  return block(
    [
      verdictLine(
        'block',
        'bump-defers-to-release-guard',
        'CHANGELOG.md is script-owned - a hand-write is overwritten or drifts.',
      ),
      fixLine,
      `Consolidating on purpose? ${CHANGELOG_BYPASS_PHRASE}`,
      '',
    ].join('\n'),
  )
}

export function check(payload: ToolCallPayload): GuardResult {
  const violation = bumpViolation(payload)
  if (!violation) {
    return undefined
  }
  if (violation.kind === 'changelog') {
    return changelogBlock(payload)
  }
  // A committed `-prerelease` version hint (e.g. 6.0.10-prerelease) IS the
  // user's named version — the hint convention exists so the human writes
  // the target into package.json and the release tooling consumes it.
  // A non-major bump under a committed hint is therefore pre-authorized;
  // MAJOR still demands its explicit phrase.
  if (!violation.major && committedVersionHint()) {
    return undefined
  }
  // The initial release exception: a private package at 0.0.0 may be bumped
  // to 0.1.0 (its first release) without the user naming the version, because
  // 0.0.0 → 0.1.0 is deterministic — it is the keel's convention for a first
  // release, not a decision that could go another way. After 0.1.0 is released,
  // the user names every subsequent version. A monorepo unified version
  // overrides this: if the repo carries a workspace versionSource that is not
  // 0.0.0, the unified version wins and this exception does not apply.
  if (!violation.major && isInitialReleaseBump()) {
    return undefined
  }
  const authorized =
    payload.transcript_path !== undefined &&
    bypassPhrasePresent(payload.transcript_path, BYPASS_PHRASE)
  const majorAuthorized =
    payload.transcript_path !== undefined &&
    bypassPhrasePresent(payload.transcript_path, MAJOR_BYPASS_PHRASE)
  if (authorized && (!violation.major || majorAuthorized)) {
    return undefined
  }
  // A committed `X.Y.Z-prerelease` hint carries the major on its own, so the
  // phrase is named only for a HAND bump. bump.mts honors the hint: it is a
  // declaration someone wrote into package.json, not a major derived from
  // commit messages, which is what the rule exists to stop.
  const majorLine = violation.major
    ? `This MAJOR hand-bump additionally requires: ${MAJOR_BYPASS_PHRASE} (a committed X.Y.Z-prerelease hint needs neither)`
    : `A MAJOR hand-bump would additionally require: ${MAJOR_BYPASS_PHRASE} (a committed X.Y.Z-prerelease hint needs neither)`
  return block(
    [
      verdictLine(
        'block',
        'bump-defers-to-release-guard',
        `agent-driven version bump (${violation.invocation}) - the release workflow owns version + CHANGELOG.`,
      ),
      `fix: name the target as a \`X.Y.Z-prerelease\` hint (allowed, no bypass needed) or gather evidence with \`node scripts/vowen/release/bump/run.mts --dry-run\`; a hand-bump needs: ${BYPASS_PHRASE}`,
      majorLine,
      '',
    ].join('\n'),
  )
}

export const hook = defineHook({
  bypass: ['release-bump', 'major-bump', 'changelog-edit'],
  bypassMode: 'manual',
  check,
  event: 'PreToolUse',
  matcher: ['Bash', 'Edit', 'MultiEdit', 'Write'],
  triggers,
  type: 'guard',
})
void runHook(hook, import.meta.url)
