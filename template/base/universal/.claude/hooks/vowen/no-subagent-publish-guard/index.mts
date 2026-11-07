#!/usr/bin/env node
import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import { splitGitSubcommand } from '../_shared/git-subcommand.mts'
import { commandsFor } from '../_shared/shell-command.mts'
import { mostRecentAssistantIsSidechain } from '../_shared/transcript.mts'

// Pre-flight: this guard can block a command that invokes `git` or `gh`. The
// dispatcher skips importing the guard when neither is present.
export const triggers: readonly string[] = ['git', 'gh']

// `gh publish` subcommands a subagent must not run: opening a PR, issue, or
// release is remote publication.
const GH_PUBLISH_SUBCOMMANDS = [
  ['pr', 'create'],
  ['issue', 'create'],
  ['release', 'create'],
] as const

// gh api REST POST endpoints that create a PR, issue, or release. `pulls` is
// the PR door; `issues` and `releases` are the publish doors. An explicit
// `-X GET` stays read-only.
const GH_API_PUBLISH_ENDPOINTS =
  /^\/?repos\/[^/]+\/[^/]+\/(?:issues|pulls|releases)\/?$/i

// True when a parsed `gh api` argv writes rather than reads. An explicit
// `-X` / `--method` of POST wins; with no method flag, `-f` / `-F` fields
// make gh POST implicitly.
function ghApiCallIsWrite(args: readonly string[]): boolean {
  for (let i = 0, { length } = args; i < length; i += 1) {
    const a = args[i]!
    if (a === '--method' || a === '-X') {
      return (args[i + 1] ?? '').toUpperCase() === 'POST'
    }
    if (a.startsWith('-X=') || a.startsWith('--method=')) {
      return a.slice(a.indexOf('=') + 1).toUpperCase() === 'POST'
    }
  }
  return args.some(
    a =>
      a === '-f' ||
      a === '-F' ||
      a === '--field' ||
      a === '--raw-field' ||
      a.startsWith('-f=') ||
      a.startsWith('-F=') ||
      a.startsWith('--field=') ||
      a.startsWith('--raw-field='),
  )
}

export function isSubagentPublishCommand(command: string): boolean {
  if (
    commandsFor(command, 'git').some(
      invocation => splitGitSubcommand(invocation.args).sub === 'push',
    )
  ) {
    return true
  }
  for (const c of commandsFor(command, 'gh')) {
    const { args } = c
    for (const [verb, action] of GH_PUBLISH_SUBCOMMANDS) {
      if (args[0] === verb && args[1] === action) {
        return true
      }
    }
    if (args[0] === 'api' && ghApiCallIsWrite(args)) {
      if (args.some(a => GH_API_PUBLISH_ENDPOINTS.test(a))) {
        return true
      }
      if (
        args.includes('graphql') &&
        args.some(
          a =>
            a.includes('createPullRequest') ||
            a.includes('createIssue') ||
            a.includes('createRelease'),
        )
      ) {
        return true
      }
    }
  }
  return false
}

export const check = bashGuard((command, payload) => {
  if (!isSubagentPublishCommand(command)) {
    return undefined
  }
  const transcriptPath = payload.transcript_path
  if (!mostRecentAssistantIsSidechain(transcriptPath)) {
    return undefined
  }
  return block(
    [
      'no-subagent-publish-guard: remote delivery needs parent review - only the parent may publish.',
      'Saw a subagent delivery command; wanted the parent to own it.',
      'fix: report the commit SHA and test results to the parent.',
    ].join('\n'),
  )
})

export const hook = defineHook({
  bypass: ['subagent-publish'],
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  triggers,
  type: 'guard',
})
void runHook(hook, import.meta.url)
