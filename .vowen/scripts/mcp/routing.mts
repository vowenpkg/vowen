import { readVowenRoutingInventory } from './routing-inventory.mts'
import { MCP_RECOMMENDATIONS } from './recommendation-catalog.mts'
import { isVowenOwnerRepo } from '../../../packages/ai/catalog/hooks/vowen/_shared/vowen/repos.mts'

export type VowenRoute = {
  readonly status: 'matched' | 'ambiguous' | 'no_match' | 'unknown'
  readonly executed: false
  readonly candidates: ReadonlyArray<{
    readonly kind: 'mcp' | 'package_script' | 'workflow'
    readonly name: string
    readonly evidence: readonly string[]
    readonly availability: 'configured' | 'unknown'
    readonly serverNames?: readonly string[] | undefined
    readonly toolPrefixes?: readonly string[] | undefined
  }>
  readonly diagnostics: readonly string[]
  readonly nextStep: string
}

const PACKAGE_ROUTES = [
  {
    script: 'npm:staged',
    // Matches the explicit alias or common staged-package inspection verbs.
    intent:
      /npm:staged|(?:check|inspect|list|show)\s+(?:the\s+)?staged\s+(?:npm\s+)?packages/u,
  },
  {
    script: 'update --patches-only',
    // Accepts both singular and plural patch-key requests.
    intent: /patch(?:es)?(?:\s+keys?)?\s+only/u,
  },
  {
    script: 'update:pnpm',
    // Supports the task name and the natural-language action.
    intent: /pnpm\s+(?:lockfile\s+)?(?:reconcile|reconciliation|update)/u,
  },
  {
    script: 'sync-package-manager-pins',
    // Matches package-manager pin synchronization requests.
    intent:
      /(?:sync|synchronize)\s+(?:package\s+)?manager\s+(?:compatibility\s+)?pins/u,
  },
  {
    script: 'vowen:update',
    // The pinned payload can be refreshed or updated.
    intent: /(?:refresh|update)\s+(?:the\s+)?pinned\s+vowen\s+payload/u,
  },
  // Lockstep is the repository's canonical synchronized dependency update.
  { script: 'lockstep', intent: /lockstep\s+(?:dependencies|update)?/u },
  {
    script: 'integrity-refresh --no-commit',
    // Provenance can be refreshed or rechecked.
    intent: /(?:recheck|refresh)\s+(?:pinned\s+)?tool\s+provenance/u,
  },
  {
    script: 'update',
    // Bare update requests are only safe when they name the target category.
    intent: /^update(?:\s+(?:dependencies|deps|packages))?$/u,
  },
] as const

function addAdminMergeCandidate(
  text: string,
  inventory: ReturnType<typeof readVowenRoutingInventory>,
  candidates: Array<VowenRoute['candidates'][number]>,
  diagnostics: string[],
): void {
  if (!/\badmin(?:istrator)?\s+merge\b/u.test(text)) {
    return
  }
  // The normalizer converts `/` in owner/repo into a space before matching.
  const target =
    /\b(?:for|in|repo(?:sitory)?)\s+([a-z0-9_.-]+)\s+([a-z0-9_.-]+)\b/u.exec(
      text,
    )
  const ownerRepo = target ? `${target[1]}/${target[2]}` : undefined
  if (!ownerRepo || !isVowenOwnerRepo(ownerRepo)) {
    diagnostics.push(
      'Admin merge requires an explicit owner/repo target in the vowen roster.',
    )
    return
  }
  const script = 'github:admin:merge'
  if (!inventory.scripts.includes(script)) {
    diagnostics.push(`Missing canonical package script: ${script}`)
    return
  }
  candidates.push({
    kind: 'package_script',
    name: `pnpm run ${script} --pr <number> --expected-source <sha>`,
    evidence: [
      `package.json scripts.${script}`,
      `vowen repository ${ownerRepo}`,
    ],
    availability: 'configured',
  })
}

function addPackageScriptCandidates(
  text: string,
  inventory: ReturnType<typeof readVowenRoutingInventory>,
  candidates: Array<VowenRoute['candidates'][number]>,
  diagnostics: string[],
): boolean {
  const matchedScripts = PACKAGE_ROUTES.filter(route => route.intent.test(text))
  for (let index = 0; index < matchedScripts.length; index += 1) {
    const route = matchedScripts[index]!
    const scriptName = route.script.split(' ')[0]!
    const evidence = inventory.scripts.includes(scriptName)
      ? [`package.json scripts.${scriptName}`]
      : []
    if (evidence.length > 0) {
      candidates.push({
        kind: 'package_script',
        name: `pnpm run ${route.script}`,
        evidence,
        availability: 'configured',
      })
    } else {
      diagnostics.push(`Missing canonical package script: ${route.script}`)
    }
  }
  return matchedScripts.length > 0
}

function routePublish(
  text: string,
  inventory: ReturnType<typeof readVowenRoutingInventory>,
  candidates: Array<VowenRoute['candidates'][number]>,
  diagnostics: string[],
): void {
  // Publish route evidence requires both a package script and workflow target.
  if (!/\b(?:publish|publishing)\b/u.test(text) || !/\bnpm\b/u.test(text)) {
    return
  }
  const workflow = inventory.workflows.find(
    item => item.name === 'publish-npm.yml',
  )
  if (inventory.scripts.includes('publish:npm') && workflow?.dispatchable) {
    candidates.push({
      kind: 'package_script',
      name: 'pnpm run publish:npm',
      evidence: ['package.json scripts.publish:npm', workflow.path],
      availability: 'configured',
    })
  } else {
    diagnostics.push(
      'The npm publish script or its canonical workflow could not be verified.',
    )
  }
}

function addWorkflowCandidate(
  workflow: NonNullable<
    ReturnType<typeof readVowenRoutingInventory>['workflows'][number]
  >,
  candidates: Array<VowenRoute['candidates'][number]>,
): void {
  candidates.push({
    kind: 'workflow',
    name: workflow.name,
    evidence: [
      `${workflow.path} workflow_dispatch inputs: ${workflow.inputs.join(', ') || 'none'}`,
    ],
    availability: 'configured',
  })
}

function routeWeeklyUpdate(
  text: string,
  dispatchMode: 'explicit' | 'automatic',
  inventory: ReturnType<typeof readVowenRoutingInventory>,
  candidates: Array<VowenRoute['candidates'][number]>,
  diagnostics: string[],
): void {
  // Prefer the package script for ordinary requests; explicit dispatch is advanced routing.
  if (
    !/weekly[- ]update\s+(?:cron|workflow)|run\s+weekly[- ]update/u.test(text)
  ) {
    return
  }
  const workflow = inventory.workflows.find(
    item => item.name === 'cron-weekly-update.yml',
  )
  const scriptReady =
    inventory.scripts.includes('weekly-update:ci') &&
    workflow?.dispatchable === true
  if (scriptReady && dispatchMode === 'automatic' && workflow) {
    if (
      !candidates.some(
        candidate => candidate.name === 'pnpm run weekly-update:ci',
      )
    ) {
      candidates.push({
        kind: 'package_script',
        name: 'pnpm run weekly-update:ci',
        evidence: ['package.json scripts.weekly-update:ci', workflow.path],
        availability: 'configured',
      })
    }
    return
  }
  if (workflow?.dispatchable) {
    addWorkflowCandidate(workflow, candidates)
  } else {
    diagnostics.push(
      'Workflow target cron-weekly-update.yml is missing or invalid.',
    )
  }
}

function routeSweep(
  text: string,
  inventory: ReturnType<typeof readVowenRoutingInventory>,
  candidates: Array<VowenRoute['candidates'][number]>,
  diagnostics: string[],
): void {
  // Full sweeps require dispatching the configured workflow.
  if (
    !/(?:cache\s+sweep|run)|(?:cache\s+)?sweep\s+(?:all|everything|jobs)/u.test(
      text,
    )
  ) {
    return
  }
  const workflow = inventory.workflows.find(
    item => item.name === 'sweep-jobs.yml',
  )
  if (workflow?.dispatchable) {
    addWorkflowCandidate(workflow, candidates)
  } else {
    diagnostics.push('Workflow target sweep-jobs.yml is missing or invalid.')
  }
}

function addMcpCandidates(
  normalized: string,
  inventory: ReturnType<typeof readVowenRoutingInventory>,
  candidates: Array<VowenRoute['candidates'][number]>,
): void {
  for (let index = 0; index < MCP_RECOMMENDATIONS.length; index += 1) {
    const server = MCP_RECOMMENDATIONS[index]!
    const matches = server.taskTerms.some(term => {
      const normalizedTerm = term
        .toLowerCase()
        .replaceAll(/[^a-z0-9]+/gu, ' ')
        .trim()
      return ` ${normalized} `.includes(` ${normalizedTerm} `)
    })
    if (matches) {
      const configured = server.serverNames.some(name =>
        inventory.servers.includes(name),
      )
      candidates.push({
        kind: 'mcp',
        name: server.label,
        evidence: [
          configured
            ? '.mcp.json declares a matching server; declaration does not establish an active connection.'
            : '.mcp.json server declaration could not be verified; active availability is unknown.',
        ],
        availability: configured ? 'configured' : 'unknown',
        serverNames: server.serverNames,
        toolPrefixes: server.toolPrefixes,
      })
    }
  }
}

function resolveRoute(
  candidates: Array<VowenRoute['candidates'][number]>,
  diagnostics: string[],
): VowenRoute {
  const unresolvedWorkflow = candidates.some(
    candidate => candidate.kind === 'workflow',
  )
  const unknownMcp = candidates.some(
    candidate =>
      candidate.kind === 'mcp' && candidate.availability === 'unknown',
  )
  const status =
    diagnostics.length > 0 && candidates.length === 0
      ? 'unknown'
      : candidates.length === 0
        ? 'no_match'
        : candidates.length > 1 || unresolvedWorkflow
          ? 'ambiguous'
          : unknownMcp
            ? 'unknown'
            : 'matched'
  return {
    status,
    executed: false,
    candidates,
    diagnostics,
    nextStep: unresolvedWorkflow
      ? 'Workflow inputs, refs, and repository selection remain unresolved; confirm them before dispatch.'
      : unknownMcp
        ? 'A configured server declaration could not be verified; inspect the active tool list before using any MCP candidate.'
        : status === 'matched'
          ? 'Use only the listed recommendation explicitly.'
          : status === 'ambiguous'
            ? 'Choose the exact operation or target before proceeding.'
            : 'Provide the exact operation or target so Vowen can route it.',
  }
}

export function routeVowenTask(
  task: string,
  options: {
    inventory?: ReturnType<typeof readVowenRoutingInventory> | undefined
  } = {},
): VowenRoute {
  const opts = { __proto__: null, ...options } as typeof options
  const inventory = opts.inventory ?? readVowenRoutingInventory()
  const text = task
    .toLowerCase()
    .replaceAll(/[^a-z0-9: -]+/gu, ' ')
    .trim()
  const candidates: Array<VowenRoute['candidates'][number]> = []
  const diagnostics = [...inventory.diagnostics]
  routePublish(text, inventory, candidates, diagnostics)
  const updateIntent = /\b(?:refresh|update|upgrade)\b/u.test(text)
  const matchedScripts = addPackageScriptCandidates(
    text,
    inventory,
    candidates,
    diagnostics,
  )
  addAdminMergeCandidate(text, inventory, candidates, diagnostics)
  const unmatchedUpdateIntent = updateIntent && !matchedScripts
  // Explicit raw dispatch requests require unresolved workflow parameters.
  const explicitWorkflowDispatch =
    /(?:raw\s+)?workflow\s+dispatch|dispatch\s+(?:the\s+)?workflow/u.test(text)
  routeWeeklyUpdate(
    text,
    explicitWorkflowDispatch ? 'explicit' : 'automatic',
    inventory,
    candidates,
    diagnostics,
  )
  routeSweep(text, inventory, candidates, diagnostics)
  const normalized = text.replaceAll(/[^a-z0-9]+/gu, ' ').trim()
  addMcpCandidates(normalized, inventory, candidates)
  if (
    unmatchedUpdateIntent &&
    !candidates.some(candidate => candidate.kind === 'mcp')
  ) {
    return {
      status: 'ambiguous',
      executed: false,
      candidates,
      diagnostics,
      nextStep: 'Specify the exact update operation and target.',
    }
  }
  return resolveRoute(candidates, diagnostics)
}
