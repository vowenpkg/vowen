// Keel check — every keel subagent is either offloaded or says why it is not.
//
// A subagent spawned through the Agent tool is always a Claude seat. Offloading
// one means its Markdown definition routes the WORK out through a CLI while the
// Claude side stays a thin router. Each prompt points at the route table in
// `scripts/vowen/ai/agent-offload.mts`, or older prompts name the backend and
// model in prose.
//
// Two ways that pair goes wrong, both silent:
//
//   1. The table routes an agent the file knows nothing about. The agent runs
//      entirely on the metered seat while the table reports it offloaded, so
//      the saving is on paper only.
//   2. An agent file is added with no entry either way. Nobody decided where it
//      runs, and the default is the expensive one.
//
// A Claude-native agent is legitimate: `security-reviewer` grades this repo's
// own posture and wants the informed expensive model. It declares that with an
// `offload: none` line, so the absence is a decision on the record rather than
// an oversight.
//
// Exit codes: 0 — every agent is routed or declares `offload: none`; 1 — at
// least one disagrees with the table or declares nothing.
//
// Usage: node scripts/vowen/check/agent-offload-routes-are-declared.mts [--quiet]

import { getScriptLogger } from '../process/script-output.mts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { globSync } from '@fleet/lib-stable/globs/match'
import { debugNs } from '@fleet/lib-stable/debug/output'

import { AGENT_ROUTES, routeForAgent } from '../ai/agent-offload.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * The marker an agent file uses to opt out of offloading, with its reason.
 */
export const OPT_OUT_MARKER = 'offload: none'
export const ROUTE_REFERENCE_PREFIX = 'scripts/vowen/ai/agent-offload.mts#'

export interface AgentDeclaration {
  readonly agent: string
  readonly declaresBackend: boolean
  readonly file: string
  readonly optsOut: boolean
  readonly routeReference?: string | undefined
}

/**
 * Read what an agent file says about where it runs.
 *
 * `declaresBackend` accepts a frontmatter reference to the route owner or the
 * legacy prose form. A reference avoids a duplicate backend or model roster.
 */
export function readAgentDeclaration(
  file: string,
  text: string,
): AgentDeclaration {
  const agent =
    /^name:\s*(?<agent>\S+)/m.exec(text)?.groups?.['agent'] ??
    path.basename(file, '.md')
  const route = routeForAgent(agent)
  const routeReference = /^route:\s*(?<route>\S+)/m.exec(text)?.groups?.[
    'route'
  ]
  return {
    agent,
    declaresBackend:
      route !== undefined &&
      (routeReference === `${ROUTE_REFERENCE_PREFIX}${agent}` ||
        (text.includes(route.backend) &&
          (route.model === '' || text.includes(route.model)))),
    file,
    optsOut: text.includes(OPT_OUT_MARKER),
    routeReference,
  }
}

/**
 * Every disagreement between the table and the agent files.
 */
export function findRoutingGaps(
  declarations: readonly AgentDeclaration[],
): string[] {
  const gaps: string[] = []
  for (const decl of declarations) {
    const route = routeForAgent(decl.agent)
    if (route === undefined) {
      if (!decl.optsOut) {
        gaps.push(
          `${decl.file}: '${decl.agent}' has no entry in AGENT_ROUTES and no '${OPT_OUT_MARKER}' line. Saw an agent nobody decided where to run; wanted either a route or a recorded opt-out. Fix: add it to AGENT_ROUTES in scripts/vowen/ai/agent-offload.mts, or add a '${OPT_OUT_MARKER}' line naming why it stays on the Claude seat.`,
        )
      }
      continue
    }
    if (decl.optsOut) {
      gaps.push(
        `${decl.file}: '${decl.agent}' is routed to ${route.backend} in AGENT_ROUTES but the file declares '${OPT_OUT_MARKER}'. Saw two answers; wanted one. Fix: remove the opt-out line, or remove the route.`,
      )
      continue
    }
    if (!decl.declaresBackend) {
      gaps.push(
        `${decl.file}: '${decl.agent}' is routed to ${route.backend} in AGENT_ROUTES but its instructions never name that backend${route.model === '' ? '' : ` or the model ${route.model}`}. Saw an agent that will run on the metered seat while the table reports it offloaded; wanted instructions that route the work out. Fix: tell the agent to run its work through ${route.backend}.`,
      )
    }
  }
  return gaps
}

/**
 * The agent files this check reads.
 */
export function agentFiles(root: string = REPO_ROOT): string[] {
  return globSync(['.claude/agents/vowen/*.md'], { absolute: true, cwd: root })
}

export async function main(): Promise<number> {
  const quiet = process.argv.includes('--quiet')
  const files = agentFiles()
  if (files.length === 0) {
    logger.fail(
      `No keel agent files found. Where: .claude/agents/vowen/*.md. Saw an empty glob; wanted at least one agent. Fix: run the cascade so the keel agents are materialised.`,
    )
    return 1
  }

  const declarations = files.map(file =>
    readAgentDeclaration(
      path.relative(REPO_ROOT, file),
      readFileSync(file, 'utf8'),
    ),
  )
  const gaps = findRoutingGaps(declarations)

  if (gaps.length > 0) {
    for (const gap of gaps) {
      logger.fail(gap)
    }
    return 1
  }

  if (!quiet) {
    const routed = declarations.filter(d => routeForAgent(d.agent)).length
    debugNs(
      'keel:check',
      `${routed} of ${declarations.length} keel agents offloaded; ${declarations.length - routed} declared Claude-native.`,
    )
  }
  return 0
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'asserts every keel subagent is either routed to an offload backend or records why it stays on the Claude seat',
  help: `Usage: node scripts/vowen/check/agent-offload-routes-are-declared.mts [--quiet]

  --quiet   report only failures

The routing table is scripts/vowen/ai/agent-offload.mts. An agent that
should stay on the Claude seat says so with an '${OPT_OUT_MARKER}' line, so the
absence of a route is a decision on the record rather than an oversight.

Currently routed: ${AGENT_ROUTES.map(r => `${r.agent} -> ${r.backend}`).join(', ')}`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
