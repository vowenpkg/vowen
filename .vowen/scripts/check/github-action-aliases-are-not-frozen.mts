#!/usr/bin/env node
/*
 * @file Verifies that an immutable GitHub Action line tag points at a full
 *   release tag on the same version line. A line tag such as `v1` or `v1.3`
 *   can remain at its original release forever. The check never requires a
 *   line tag to move and never requires a line tag for a new major release.
 */

import process from 'node:process'

import { gitSync } from '../git/exec.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptLogger } from '../process/script-output.mts'
import {
  loadRosterFromRepo,
  publishesTo,
  resolveRepoName,
} from '../../../packages/ai/catalog/hooks/vowen/_shared/vowen/roster.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export type ActionTagKind = 'ignored' | 'line' | 'release'

export interface ActionReleaseCommit {
  readonly commit: string
  readonly release: string
}

export interface LineTagResolution {
  readonly line: string
  readonly lineCommit: string
  readonly releases: readonly ActionReleaseCommit[]
}

export interface InvalidLineTagFinding extends LineTagResolution {}

export function classifyActionTagKind(tag: string): ActionTagKind {
  if (!tag.startsWith('v')) {
    return 'ignored'
  }
  const segments = tag.slice(1).split('.')
  if (segments.length < 1 || segments.length > 3) {
    return 'ignored'
  }
  if (!segments.every(segment => /^\d+$/.test(segment))) {
    return 'ignored'
  }
  return segments.length === 3 ? 'release' : 'line'
}

export function releaseTagsForLine(
  line: string,
  releases: readonly string[],
): readonly string[] {
  if (classifyActionTagKind(line) !== 'line') {
    return []
  }
  const prefix = `${line}.`
  return releases.filter(
    release =>
      classifyActionTagKind(release) === 'release' &&
      release.startsWith(prefix),
  )
}

export function judgeImmutableLineTags(
  resolutions: readonly LineTagResolution[],
): readonly InvalidLineTagFinding[] {
  return resolutions.filter(
    resolution =>
      Boolean(resolution.lineCommit) &&
      resolution.releases.length > 0 &&
      !resolution.releases.some(
        release => release.commit === resolution.lineCommit,
      ),
  )
}

export function formatInvalidLineTagFinding(
  finding: InvalidLineTagFinding,
  repoName: string,
): string {
  const releases = finding.releases.map(({ release }) => release).join(', ')
  return (
    `[github-action-aliases-are-not-frozen] the immutable ${finding.line} line tag does not point at a full release on its line.\n` +
    `  What:   a workflow pinning \`${repoName}@${finding.line}\` runs content without a matching full release tag.\n` +
    `  Where:  \`${finding.line}\` -> ${finding.lineCommit}; releases on that line: ${releases}.\n` +
    `  Saw:    no full release on the ${finding.line} line points at ${finding.lineCommit}.\n` +
    `  Fix:    publish a full release tag for this commit, or remove the line tag with the required vowen-tag-protection exemption. Never move an existing v* tag.`
  )
}

function listGitTags(repoRoot: string): string[] {
  const result = gitSync(['tag', '--list'], { cwd: repoRoot })
  if (result.status !== 0) {
    return []
  }
  const stdout = typeof result.stdout === 'string' ? result.stdout : ''
  return stdout
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
}

function commitForTag(repoRoot: string, tag: string): string | undefined {
  const result = gitSync(['rev-list', '-n', '1', tag], { cwd: repoRoot })
  if (result.status !== 0) {
    return undefined
  }
  const stdout = typeof result.stdout === 'string' ? result.stdout.trim() : ''
  return stdout || undefined
}

export function main(): void {
  const roster = loadRosterFromRepo(REPO_ROOT)
  if (!roster) {
    logger.log(
      '[github-action-aliases-are-not-frozen] SKIPPED — no sync roster resolved.',
    )
    return
  }
  const repoName = resolveRepoName(REPO_ROOT)
  if (!repoName) {
    logger.log(
      '[github-action-aliases-are-not-frozen] SKIPPED — could not resolve this repo’s roster name.',
    )
    return
  }
  if (!publishesTo(roster, repoName, 'github-action')) {
    logger.log(
      `[github-action-aliases-are-not-frozen] SKIPPED — ${repoName} does not publish to the github-action channel.`,
    )
    return
  }

  const lines: string[] = []
  const releases: string[] = []
  for (const tag of listGitTags(REPO_ROOT)) {
    const kind = classifyActionTagKind(tag)
    if (kind === 'line') {
      lines.push(tag)
    } else if (kind === 'release') {
      releases.push(tag)
    }
  }

  if (!lines.length) {
    logger.log(
      '[github-action-aliases-are-not-frozen] no immutable line tags — consumers pin a full release or commit SHA.',
    )
    return
  }

  const resolutions: LineTagResolution[] = lines.map(line => ({
    __proto__: null,
    line,
    lineCommit: commitForTag(REPO_ROOT, line) ?? '',
    releases: releaseTagsForLine(line, releases).map(release => ({
      __proto__: null,
      commit: commitForTag(REPO_ROOT, release) ?? '',
      release,
    })),
  }))
  const findings = judgeImmutableLineTags(resolutions)

  if (!findings.length) {
    logger.log(
      `[github-action-aliases-are-not-frozen] every immutable line tag (${lines.join(', ')}) points at a full release on its line.`,
    )
    return
  }

  for (const finding of findings) {
    logger.fail(formatInvalidLineTagFinding(finding, repoName))
  }
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'verifies immutable action line tags point at full releases on their lines',
  help: 'Usage: node .vowen/scripts/check/github-action-aliases-are-not-frozen.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
