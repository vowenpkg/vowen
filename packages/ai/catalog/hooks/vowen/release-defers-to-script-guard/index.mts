#!/usr/bin/env node
// Claude Code PreToolUse hook — release-defers-to-script-guard.
//
// Makes the agent STOP reasoning about releases and just run the code-is-law
// release scripts. In a vowen-managed repo the release + publish pipeline
// scripts OWN every release step — readiness, the version bump, the changelog,
// the registry stage, the approve, the tag, and the GitHub release. So this
// guard BLOCKS a HAND-ROLLED release step run from Bash, because reaching for
// one means the agent is doing by hand what the script already owns end to end.
//
// BLOCKED hand-rolled steps:
//   - `npm|pnpm|yarn version <arg>` — a manifest version mutation. A bare `npm
//     version` with no argument only prints, so it passes.
//   - `npm|pnpm|yarn publish` — a registry publish.
//   - `npm pkg set version=<x>` — a manifest version write by another route.
//   - a package.json "version" edit via sed, perl, or jq, or a shell redirect
//     that writes package.json a version value.
//   - `git tag <v-semver>` — creating a release tag, and `git push --tags` /
//     `git push --follow-tags` / `git push <remote> <v-semver>` — pushing one.
//   - a direct `node .vowen/scripts/release/bump/run.mts` run — the bump is reached only
//     THROUGH the pipeline, never called directly.
//   - `cargo publish` — a crates.io release. Permanent on upload, exactly like
//     an npm version, so it is blocked flat like `npm publish`.
//   - `docker|podman push`, `oras push`, or `docker buildx build --push` whose
//     target names ghcr.io — an OCI release to the vowen's container registry.
//     A push to any other registry is a dev round-trip and passes.
//   - `gh release create|edit|upload|delete|delete-asset` — a GitHub release
//     mutation. The publish pipeline cuts the tag and the immutable release
//     LAST, behind a registry-liveness gate, so a hand-run `gh release` races
//     that ordering. `gh release view|list|download` are read-only and pass.
//
//   - a `--tag` / `--dist-tag` on a pipeline script — the release CHANNEL. A
//     `X.Y.Z-prerelease` version in the manifest is a release HINT the pipeline
//     CONSUMES to derive a full release, not a prerelease to ship as-is. An
//     agent that reads that version, concludes "prerelease, so publish under
//     next", and passes a channel has reasoned about a decision the script owns
//     — and lands the release on the wrong dist-tag.
//
// ALLOWED, never blocked:
//   - `node .vowen/scripts/release/pipeline/run.mts` and the fixed npm entry
//     scripts with their operational args. The script derives or consumes the
//     version, prerelease hints included, so the agent must NOT reason about
//     which version or channel to pass.
//   - read-only git — status, log, diff, `tag -l`, show — and every non-release
//     command.
//
// The decision is a PURE function, decideReleaseGuard, over the parsed command,
// so it is exhaustively unit-tested without touching the filesystem. Each git,
// npm, pnpm, and yarn segment is AST-parsed via commandsFor — robust to leading
// env assignments, `git -C <path>`, quoting, and `&&` / `;` chains — so a quoted
// "`npm publish`" inside a message never false-fires.
//
// Does NOT fire when:
//   - the context is CI — CI / GITHUB_ACTIONS / CONTINUOUS_INTEGRATION set. CI
//     runs the release through its own workflow, not an interactive agent.
//   - the acted-on repo is not vowen-managed — scope 'convention' stands the
//     hook down in a foreign repo.
//
// Bypass: `Allow release-script bypass` typed verbatim in a recent user turn.
//
// Fails open on parse / payload errors — a guard bug must not block every Bash
// call.

import process from 'node:process'

import { normalizePath } from '../_shared/normalize-path.mts'

import { extractGitCwd } from '../_shared/git/cwd.mts'
import {
  splitGitSubcommand,
  splitSubcommandArgs,
} from '../_shared/git/subcommand.mts'
import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import { commandsFor } from '../_shared/shell/command.mts'
import { firstPositionalArg, isAliasTagName } from '../_shared/tag-shapes.mts'

// Pre-flight skip hint: detection only fires when one of these appears in the
// raw command. The manifest-edit vectors all name package.json, so that token
// covers the sed / perl / jq / redirect cases without listing those binaries.
export const triggers: readonly string[] = [
  'cargo',
  'docker',
  'gh',
  'git',
  'node',
  'npm',
  'oras',
  'package.json',
  'pnpm',
  'podman',
  'yarn',
]

// Stable identifier for CI scripts / ndjson reporters to branch on instead of
// substring-matching the human message.
export const ERR_RELEASE_DEFERS_TO_SCRIPT = 'ERR_VOWEN_RELEASE_DEFERS_TO_SCRIPT'

// Package-manager global options that consume the following token as their
// value, so the subcommand scan skips both.
const PM_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--dir',
  '--filter',
  '--prefix',
  '--workspace',
  '-C',
  '-F',
  '-w',
])

// `git tag` options that consume the following token, so a value like a tag
// message is never misread as a positional release tag.
const TAG_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--file',
  '--local-user',
  '--message',
  '-F',
  '-m',
  '-u',
])

// `git push` options that consume the following token.
const PUSH_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--exec',
  '--push-option',
  '--receive-pack',
  '--repo',
  '-o',
])

// The package managers whose `version` / `publish` / `pkg set version`
// subcommands mutate a release, listed for the segment scan.
const PM_BINARIES: readonly string[] = ['npm', 'pnpm', 'yarn']

// The tools that can rewrite package.json's version in place from Bash.
const EDIT_BINARIES: readonly string[] = ['jq', 'perl', 'sed']

// The container tools whose `push` ships an OCI artifact to a registry.
const OCI_BINARIES: readonly string[] = ['docker', 'oras', 'podman']

// The vowen's container registry. A push naming any other host is a dev
// round-trip, so the OCI rule keys on this host rather than on `push` alone.
const VOWEN_OCI_REGISTRY = 'ghcr.io'

// The `gh release` subcommands that MUTATE a release. `view`, `list`, and
// `download` are read-only and absent on purpose.
const GH_RELEASE_MUTATIONS: ReadonlySet<string> = new Set([
  'create',
  'delete',
  'delete-asset',
  'edit',
  'upload',
])

// A release tag: an optional `v` prefix then a full semver, anchored end to end
// so a tag message like `1.2.3 ships` never matches. A `refs/tags/` lead is
// stripped first so a fully-qualified push refspec still resolves.
const RELEASE_TAG_RE = /^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/

// A version-write signal in a manifest edit: the JSON key `"version"`, a jq
// `.version` path, or a `version=` / `version:` assignment. Names no shell
// binary, so it is not a command-parsing regex.
const VERSION_WRITE_TOKEN_RE = /"version"|\.version\b|version\s*[:=]/

// A shell redirect target: the token after `>` or `>>`. Captures the path so a
// redirect that writes package.json can be recognized, since the AST parser
// drops redirect operands from a segment's args.
const REDIRECT_TARGET_RE = /(?:^|[\s|&;])>>?\s*['"]?([^\s'"|&;<>]+)/g

/**
 * A release-guard verdict. `blocked: false` allows; a block carries a human
 * `reason` label for the hand-rolled step it fired on — `npm publish`, `git tag
 * v1.2.3`.
 */
export interface ReleaseGuardDecision {
  readonly blocked: boolean
  readonly reason?: string | undefined
}

const ALLOW: ReleaseGuardDecision = { blocked: false }

// True when `arg` names a release tag, with a `refs/tags/` prefix stripped so a
// fully-qualified push refspec still resolves.
function isReleaseTag(arg: string): boolean {
  const ref = arg.startsWith('refs/tags/')
    ? arg.slice('refs/tags/'.length)
    : arg
  return RELEASE_TAG_RE.test(ref)
}

// The first positional token that names a release tag, skipping value-flag
// values so a `-m <message>` value is never mistaken for one.
function positionalReleaseTag(
  args: readonly string[],
  valueFlags: ReadonlySet<string>,
): string | undefined {
  for (let i = 0, { length } = args; i < length; i += 1) {
    const arg = args[i]!
    if (arg.startsWith('-')) {
      if (valueFlags.has(arg)) {
        i += 1
      }
      continue
    }
    if (isReleaseTag(arg)) {
      return arg
    }
  }
  return undefined
}

/**
 * True when `arg` names a floating alias tag rather than a release tag.
 * Re-exported from `_shared/tag-shapes.mts` so this guard and
 * version-bump-order-guard classify a tag name the same way.
 */
export function isAliasTag(arg: string): boolean {
  return isAliasTagName(arg)
}

// True when `arg` is a path whose basename is package.json.
function isPackageJsonArg(arg: string): boolean {
  const normalized = normalizePath(arg)
  return normalized === 'package.json' || normalized.endsWith('/package.json')
}

// True when the raw command redirects into package.json with `>` or `>>`.
function hasPackageJsonRedirect(command: string): boolean {
  REDIRECT_TARGET_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = REDIRECT_TARGET_RE.exec(command)) !== null) {
    if (isPackageJsonArg(match[1]!)) {
      return true
    }
  }
  return false
}

// The direct `bump.mts` run in a `node` segment, or undefined. Matches the bump
// script on a path-segment boundary so a sibling like `lockstep/auto-bump.mts`
// — a different surface with its own flow — passes untouched.
function directBumpReason(command: string): string | undefined {
  for (const cmd of commandsFor(command, 'node')) {
    // Only the ENTRY script counts. Scanning every arg matched the filename
    // wherever it appeared, so `node .vowen/scripts/lint.mts …/bump.mts` and a
    // coverage run scoped to the file were both refused as if they were
    // releases — the guard blocked reading the file, not bumping with it.
    const entry = cmd.args.find(arg => !arg.startsWith('-'))
    if (entry === undefined) {
      continue
    }
    const normalized = normalizePath(entry)
    if (
      normalized === 'bump.mts' ||
      normalized.endsWith('/bump.mts') ||
      normalized === 'release/bump/run.mts' ||
      normalized.endsWith('/release/bump/run.mts')
    ) {
      return `node ${entry}`
    }
  }
  return undefined
}

// The package-manager release mutation in `command`, or undefined. A `version`
// subcommand counts only with a mutating argument; a bare `<pm> version` prints
// and passes.
function packageManagerReason(command: string): string | undefined {
  for (let i = 0, { length } = PM_BINARIES; i < length; i += 1) {
    const binary = PM_BINARIES[i]!
    for (const cmd of commandsFor(command, binary)) {
      const { rest, sub } = splitSubcommandArgs(cmd.args, PM_VALUE_FLAGS)
      if (sub === 'version' && rest.length > 0) {
        return `${binary} version`
      }
      if (sub === 'publish') {
        return `${binary} publish`
      }
      if (
        binary === 'npm' &&
        sub === 'pkg' &&
        rest.includes('set') &&
        rest.some(arg => arg === 'version' || arg.startsWith('version='))
      ) {
        return 'npm pkg set version'
      }
    }
  }
  return undefined
}

// The first positional token in `args`, skipping flags. A cargo toolchain
// selector (`cargo +nightly publish`) leads with `+`, so it is skipped too.
function firstSubcommand(args: readonly string[]): string | undefined {
  for (let i = 0, { length } = args; i < length; i += 1) {
    const arg = args[i]!
    if (arg.startsWith('-') || arg.startsWith('+')) {
      continue
    }
    return arg
  }
  return undefined
}

// The crates.io publish in a `cargo` segment, or undefined. A crates.io version
// is permanent once uploaded, so this blocks flat, like `npm publish`.
function cargoReason(command: string): string | undefined {
  for (const cmd of commandsFor(command, 'cargo')) {
    if (firstSubcommand(cmd.args) === 'publish') {
      return 'cargo publish'
    }
  }
  return undefined
}

// True when any arg names the vowen's container registry, so a push to another
// host stays a dev round-trip.
function targetsVowenRegistry(args: readonly string[]): boolean {
  return args.some(arg => arg.includes(VOWEN_OCI_REGISTRY))
}

// The OCI release push in a `docker` / `podman` / `oras` segment, or undefined.
// Covers both the plain `push` and the `buildx build --push` form, which ships
// the image without ever naming `push` as a subcommand.
function ociPushReason(command: string): string | undefined {
  for (let i = 0, { length } = OCI_BINARIES; i < length; i += 1) {
    const binary = OCI_BINARIES[i]!
    for (const cmd of commandsFor(command, binary)) {
      if (!targetsVowenRegistry(cmd.args)) {
        continue
      }
      const sub = firstSubcommand(cmd.args)
      if (sub === 'push') {
        return `${binary} push`
      }
      if (
        binary === 'docker' &&
        sub === 'buildx' &&
        cmd.args.includes('build') &&
        cmd.args.includes('--push')
      ) {
        return 'docker buildx build --push'
      }
    }
  }
  return undefined
}

// The GitHub release mutation in a `gh` segment, or undefined. Only the
// mutating subcommands count; `gh release view|list|download` read and pass.
function ghReleaseReason(command: string): string | undefined {
  for (const cmd of commandsFor(command, 'gh')) {
    const positionals = cmd.args.filter(
      arg => !arg.startsWith('-') && !arg.startsWith('+'),
    )
    if (positionals[0] !== 'release') {
      continue
    }
    const sub = positionals[1]
    if (sub !== undefined && GH_RELEASE_MUTATIONS.has(sub)) {
      return `gh release ${sub}`
    }
  }
  return undefined
}

// The release-tag create or push in a `git` segment, or undefined. A `git tag`
// listing — `-l` / `--list` — is read-only and passes; a `git push` is a
// release only when it carries `--tags` / `--follow-tags` or a v-semver
// refspec.
function gitTagReason(command: string): string | undefined {
  for (const cmd of commandsFor(command, 'git')) {
    const { rest, sub } = splitGitSubcommand(cmd.args)
    if (sub === 'tag') {
      if (rest.includes('-l') || rest.includes('--list')) {
        continue
      }
      // The tag being WRITTEN is the first positional; a later one is only the
      // commit-ish it points at. `git tag -f v1 v1.3.2` writes the alias `v1`
      // and merely READS `v1.3.2`, so blocking on the source ref would refuse
      // routine alias maintenance the release scripts do not own.
      const written = firstPositionalArg(rest, TAG_VALUE_FLAGS)
      if (written && isAliasTag(written)) {
        continue
      }
      const tag = positionalReleaseTag(rest, TAG_VALUE_FLAGS)
      if (tag) {
        return `git tag ${tag}`
      }
    }
    if (sub === 'push') {
      if (rest.includes('--tags')) {
        return 'git push --tags'
      }
      if (rest.includes('--follow-tags')) {
        return 'git push --follow-tags'
      }
      const tag = positionalReleaseTag(rest, PUSH_VALUE_FLAGS)
      if (tag) {
        return `git push ${tag}`
      }
    }
  }
  return undefined
}

// A package.json "version" edit via sed / perl / jq, or a shell redirect that
// writes package.json a version value, or undefined. The tool vectors need both
// a package.json arg and a version-write token; the redirect vector needs a
// package.json target and a version-write token anywhere in the command.
function packageJsonVersionEditReason(command: string): string | undefined {
  for (let i = 0, { length } = EDIT_BINARIES; i < length; i += 1) {
    const binary = EDIT_BINARIES[i]!
    for (const cmd of commandsFor(command, binary)) {
      if (
        cmd.args.some(isPackageJsonArg) &&
        cmd.args.some(arg => VERSION_WRITE_TOKEN_RE.test(arg))
      ) {
        return `${binary} package.json version edit`
      }
    }
  }
  if (hasPackageJsonRedirect(command) && VERSION_WRITE_TOKEN_RE.test(command)) {
    return 'package.json version edit'
  }
  return undefined
}

// The pipeline entry scripts whose release-shaping arguments the script itself
// derives. Matched on a path-segment boundary, like `directBumpReason`.
const PIPELINE_SCRIPTS: readonly string[] = [
  'npm/publish/run.mts',
  'release/pipeline/run.mts',
]

// The channel-naming flags a pipeline derives rather than accepts from an
// agent. `--tag=x` is the same decision spelled with an equals sign.
const CHANNEL_FLAGS: ReadonlySet<string> = new Set(['--dist-tag', '--tag'])

// Flags that DISCARD the pipeline's recorded version decision. `--reset` clears
// the state file, and the target version in it is the one the USER named - so
// clearing it is an agent overwriting that decision, one step removed from
// naming a version outright. The npm-publish workflow and the package.json
// release scripts own the version end to end; an agent's part is to run them,
// never to reset what they recorded.
const STATE_DISCARDING_FLAGS: ReadonlySet<string> = new Set(['--reset'])

// True when `entry` names one of the pipeline scripts.
function isPipelineScript(entry: string): boolean {
  const normalized = normalizePath(entry)
  for (let i = 0, { length } = PIPELINE_SCRIPTS; i < length; i += 1) {
    const script = PIPELINE_SCRIPTS[i]!
    if (normalized === script || normalized.endsWith(`/${script}`)) {
      return true
    }
  }
  return false
}

// A channel flag passed to a pipeline script, or undefined. The channel follows
// from the version the pipeline produces, so naming one by hand is the agent
// deciding what the script decides.
function pipelineChannelReason(command: string): string | undefined {
  for (const cmd of commandsFor(command, 'node')) {
    const entry = cmd.args.find(arg => !arg.startsWith('-'))
    if (entry === undefined || !isPipelineScript(entry)) {
      continue
    }
    for (let i = 0, { length } = cmd.args; i < length; i += 1) {
      const arg = cmd.args[i]!
      const name = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg
      if (CHANNEL_FLAGS.has(name)) {
        return `${name} on ${normalizePath(entry)}`
      }
    }
  }
  return undefined
}

/**
 * A state-discarding flag passed to a pipeline script, or undefined.
 *
 * The pipeline records the version the user named. Clearing that record is the
 * agent deciding the version is wrong, which is the one call it never makes.
 */
export function pipelineStateResetReason(command: string): string | undefined {
  for (const cmd of commandsFor(command, 'node')) {
    const entry = cmd.args.find(arg => !arg.startsWith('-'))
    if (entry === undefined || !isPipelineScript(entry)) {
      continue
    }
    for (let i = 0, { length } = cmd.args; i < length; i += 1) {
      const arg = cmd.args[i]!
      const name = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg
      if (STATE_DISCARDING_FLAGS.has(name)) {
        return `${name} on ${normalizePath(entry)}`
      }
    }
  }
  return undefined
}

/**
 * Decide whether a Bash `command` must be blocked as a hand-rolled release
 * step. Pure — no filesystem, no environment. Evaluates every git / npm / pnpm
 * / yarn / node segment of a chained command, plus a manifest-edit vector via
 * sed / perl / jq or a shell redirect.
 *
 * BLOCKS a manifest version mutation, a registry publish on any surface (npm,
 * crates.io, a ghcr.io OCI push, a GitHub release mutation), a release tag
 * create or push, a direct bump run, a channel flag on a pipeline script, and a
 * flag that discards the pipeline's recorded version. ALLOWS the sanctioned
 * release/pipeline/run.mts / npm/publish/run.mts scripts with their
 * operational args, read-only git, and everything else — those simply match no
 * rule.
 */
export function decideReleaseGuard(command: string): ReleaseGuardDecision {
  const reason =
    directBumpReason(command) ??
    packageManagerReason(command) ??
    cargoReason(command) ??
    ociPushReason(command) ??
    ghReleaseReason(command) ??
    gitTagReason(command) ??
    packageJsonVersionEditReason(command) ??
    pipelineChannelReason(command) ??
    pipelineStateResetReason(command)
  return reason ? { blocked: true, reason } : ALLOW
}

/**
 * True when the environment looks like CI, where the release runs through its
 * own workflow rather than an interactive agent.
 */
export function isCiEnv(env: NodeJS.ProcessEnv): boolean {
  return Boolean(
    env['CI'] || env['GITHUB_ACTIONS'] || env['CONTINUOUS_INTEGRATION'],
  )
}

export function formatBlock(
  decision: ReleaseGuardDecision,
  repoDir: string,
): string {
  const reason = decision.reason ?? 'a hand-rolled release step'
  const channel = reason.includes('-tag on ')
  const fix = channel
    ? 'fix: drop the flag and re-run the pipeline bare. The channel follows from the version the pipeline produces, and a `X.Y.Z-prerelease` manifest version is a release HINT it consumes into a full release - not a prerelease to ship under its own dist-tag. Do not reason about which channel or version to pass.'
    : 'fix: run `pnpm run publish:npm`, inspect `pnpm run npm:staged`, then approve with `pnpm run npm:approve`. Use `pnpm run release:github` only for GitHub release assets.'
  return [
    `release-defers-to-script-guard: the release is code-is-law; the pipeline scripts own every release step. [${ERR_RELEASE_DEFERS_TO_SCRIPT}]`,
    `What: ${reason} where: ${repoDir} saw: a hand-rolled release step`,
    fix,
  ].join('\n')
}

export const check = bashGuard(command => {
  // CI runs the release through its own workflow — no interactive agent to gate.
  if (isCiEnv(process.env)) {
    return undefined
  }
  const decision = decideReleaseGuard(command)
  if (!decision.blocked) {
    return undefined
  }
  return block(formatBlock(decision, extractGitCwd(command)))
})

export const hook = defineHook({
  bypass: ['release-script'],
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  scope: 'convention',
  triggers,
  type: 'guard',
})
void runHook(hook, import.meta.url)
