/*
 * @file Claude Code PreToolUse hook — prefer-mcp-server-nudge.
 *
 * One hook recommends the configured vowen MCP servers when a session reaches
 * for their underlying CLI, URL, store, or file-search command instead.
 *
 * Reaching a server the hard way costs three things the structured tools do not:
 *   - The page behind the URL is rendered HTML behind a login, so a fetch gets
 *     a sign-in wall or a JS shell rather than the record.
 *   - Fields arrive as prose to re-parse instead of typed values, so an issue
 *     state or a screen's palette has to be read back out of markup.
 *   - Writes have no path at all. A fetch can read a page; only the tools can
 *     save a comment, move a status, or create a ticket.
 *
 * The vowen MCP recommendation registry owns the server names, tool prefixes,
 * task terms, and payoffs. This hook owns only shell and URL reach detection.
 *
 * Stderr reminder; never blocks. Every registered prefix is listed because the
 * active client and checkout determine which server surface is available.
 *
 * Scope: Bash (a URL anywhere among the command's real arguments) and WebFetch
 * (its `url` input). Skipped:
 *   - a URL inside a `git commit -m` / `gh --body` prose value — a mention of a
 *     ticket, not a reach for it;
 *   - a bare host carrying neither a scheme nor a path (`linear.app` written in
 *     a sentence or handed to a search as a pattern);
 *   - a host that merely starts with a target host (`notionfake.com`).
 */

import { toUnixPath } from '../_shared/normalize-path.mts'

import { MCP_RECOMMENDATIONS } from '../../../../../../.vowen/scripts/mcp/recommendation-catalog.mts'
import { defineHook, notify, runHook } from '../_shared/guard.mts'
import { readCommand } from '../_shared/payload.mts'
import { commandsFor, parseCommands } from '../_shared/shell/command.mts'
import { searchesAtPipelineHead } from './search.mts'

import type { GuardCheck, GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import type { McpRecommendation } from '../../../../../../.vowen/scripts/mcp/recommendation-catalog.mts'

// Flags on `gh` / `git` whose value is prose a human wrote rather than a target
// the command reaches. A URL inside one of these is a mention, so the value is
// dropped before the signal scan. Scoped to those two
// binaries on purpose: `-b` means `--cookie` to curl and `-t` means
// `--telnet-option`, so a blanket short-flag list would drop real arguments.
const PROSE_FLAGS: ReadonlySet<string> = new Set([
  '--body',
  '--body-text',
  '--message',
  '--title',
  '-b',
  '-m',
  '-t',
])

// The binaries whose flags PROSE_FLAGS describes.
const PROSE_FLAG_BINARIES: ReadonlySet<string> = new Set(['gh', 'git'])

/*
 * A URL-ish token, in three captured parts:
 *   1. `(https?:\/\/)?` — the optional scheme.
 *   2. `((?:[a-z0-9-]+\.)+[a-z]{2,})` — dot-separated host labels ending in a
 *      two-or-more-letter TLD, so `linear.app` and `docs.notion.so` both land
 *      in this group.
 *   3. `(\/[^\s'"`<>|)\]]*)?` — the optional path, stopped by whitespace or a
 *      quote/bracket the shell or a sentence would put after a URL.
 * `(?::\d+)?` between 2 and 3 absorbs a port without capturing it. A candidate
 * counts only when group 1 or group 3 is present, so a bare `linear.app` in a
 * sentence is a mention rather than a reach.
 */
const URL_CANDIDATE_RE =
  /(https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?::\d+)?(\/[^\s'"`<>|)\]]*)?/gi

/**
 * A matched row plus how it was spotted, phrased for the nudge.
 */
export interface McpServerReach {
  readonly detail: string
  readonly server: McpRecommendation
}

/**
 * True for the `--flag=value` spelling of a prose flag, whose value rides in
 * the same token.
 */
export function isProseFlagAssignment(arg: string): boolean {
  const eq = arg.indexOf('=')
  return eq > 0 && PROSE_FLAGS.has(arg.slice(0, eq))
}

/**
 * The tokens of `command` a reach signal may legitimately come from: every
 * parsed segment's binary and arguments, with `gh`/`git` prose-flag values
 * dropped.
 *
 * Parsed rather than scanned, so quoting and `&&` chains are handled, a heredoc
 * body (data, never a command) contributes nothing, and a commit message is a
 * single droppable token instead of loose words.
 */
export function reachSignalTokens(command: string): string[] {
  const tokens: string[] = []
  const commands = parseCommands(command)
  for (let i = 0, { length } = commands; i < length; i += 1) {
    const cmd = commands[i]!
    tokens.push(cmd.binary)
    const dropsProse = PROSE_FLAG_BINARIES.has(cmd.binary)
    const { args } = cmd
    for (let j = 0, jLen = args.length; j < jLen; j += 1) {
      const arg = args[j]!
      if (dropsProse && PROSE_FLAGS.has(arg)) {
        // Drop the flag AND the separate token holding its value.
        j += 1
        continue
      }
      if (dropsProse && isProseFlagAssignment(arg)) {
        continue
      }
      tokens.push(arg)
    }
  }
  return tokens
}

/**
 * True when `host` is `serverHost` itself or a subdomain of it. A longer host
 * that merely starts with the target (`notionfake.com` against `notion.com`)
 * is not a match, which is the whole point of comparing on the dot boundary.
 */
export function hostReachesServer(host: string, serverHost: string): boolean {
  const lower = host.toLowerCase()
  return lower === serverHost || lower.endsWith(`.${serverHost}`)
}

/**
 * Every server a stretch of text reaches by URL, deduplicated and in the order
 * first seen. Pass the joined signal tokens for a Bash command, or the `url`
 * input for a WebFetch — one code path, so the two surfaces cannot drift.
 */
export function urlReachedServers(text: string): McpServerReach[] {
  const reaches: McpServerReach[] = []
  const seen = new Set<string>()
  for (const match of text.matchAll(URL_CANDIDATE_RE)) {
    const scheme = match[1]
    const host = match[2]!
    const urlPath = match[3]
    if (!scheme && !urlPath) {
      continue
    }
    for (let i = 0, { length } = MCP_RECOMMENDATIONS; i < length; i += 1) {
      const server = MCP_RECOMMENDATIONS[i]!
      if (seen.has(server.label)) {
        continue
      }
      if (server.hosts.some(h => hostReachesServer(host, h))) {
        seen.add(server.label)
        reaches.push({
          detail: `reached by a \`${host.toLowerCase()}\` URL`,
          server,
        })
      }
    }
  }
  return reaches
}

/**
 * Every server a Bash command reaches the hard way: a URL among its real
 * arguments, one of its CLIs at a command position, or a path into its own
 * store. One entry per server, so a repeated reach reports once.
 */
export function commandReachedServers(command: string): McpServerReach[] {
  const tokens = reachSignalTokens(command)
  const reaches = urlReachedServers(tokens.join(' '))
  const seen = new Set(reaches.map(reach => reach.server.label))
  for (let i = 0, { length } = MCP_RECOMMENDATIONS; i < length; i += 1) {
    const server = MCP_RECOMMENDATIONS[i]!
    if (seen.has(server.label)) {
      continue
    }
    const binary = server.binaries.find(b => commandsFor(command, b).length > 0)
    if (binary) {
      reaches.push({
        detail: `reached by the \`${binary}\` binary at a command position`,
        server,
      })
      continue
    }
    const marker = server.pathMarkers.find(m =>
      tokens.some(token => toUnixPath(token).includes(m)),
    )
    if (marker) {
      reaches.push({
        detail: `reached by a path into \`${marker}\``,
        server,
      })
    }
  }
  const searches = searchesAtPipelineHead(command)
  const fff = MCP_RECOMMENDATIONS.find(server =>
    server.serverNames.includes('vowen-fff'),
  )
  if (searches.length > 0 && fff && !seen.has(fff.label)) {
    reaches.push({
      detail: `reached by \`${searches.join('`, `')}\` at a pipeline head`,
      server: fff,
    })
  }
  return reaches
}

/**
 * The stderr reminder for one or more reached servers.
 */
export function formatServerNudge(reaches: readonly McpServerReach[]): string {
  const labels = reaches.map(reach => reach.server.label)
  const lines = [
    `prefer-mcp-server-nudge: Ask Vowen \`recommend_mcp\` first for a read-only route; ${labels.map(label => `\`${label}\``).join(', ')} may be a specialized MCP candidate:`,
  ]
  for (let i = 0, { length } = reaches; i < length; i += 1) {
    const { detail, server } = reaches[i]!
    const tools = server.toolPrefixes
      .map(prefix => `${prefix}${prefix.endsWith('__') ? '…' : ''}`)
      .join(' or ')
    lines.push(
      `  ${server.label} - ${detail}; inspect candidate tools ${tools} only if that server is active.`,
    )
  }
  return lines.join('\n')
}

export const check: GuardCheck = (payload: ToolCallPayload): GuardResult => {
  const tool = payload?.tool_name
  if (tool === 'Bash') {
    const command = readCommand(payload)
    if (!command) {
      return undefined
    }
    const reaches = commandReachedServers(command)
    return reaches.length === 0 ? undefined : notify(formatServerNudge(reaches))
  }
  if (tool === 'WebFetch') {
    const url = payload?.tool_input?.url
    if (typeof url !== 'string' || url === '') {
      return undefined
    }
    const reaches = urlReachedServers(url)
    return reaches.length === 0 ? undefined : notify(formatServerNudge(reaches))
  }
  return undefined
}

export const hook = defineHook({
  check,
  event: 'PreToolUse',
  matcher: ['Bash', 'WebFetch'],
  type: 'nudge',
})

void runHook(hook, import.meta.url)
