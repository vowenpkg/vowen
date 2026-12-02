import { statSync } from 'node:fs'
import path from 'node:path'

import { defineHook, notify, runHook } from '../_shared/guard.mts'
import {
  findRepoRoot,
  spawnDetachedServer,
} from '../../../../../../.vowen/scripts/ai/infra.mts'
import {
  CLAUDE_SHIM_PORT,
  CODEX_SHIM_PORT,
  SHIM_PROBE_TIMEOUT_MS,
  SHIM_SPAWN_WAIT_BUDGET_MS as SPAWN_WAIT_BUDGET_MS,
  SPAWN_POLL_INTERVAL_MS,
} from '../../../../../../.vowen/scripts/balancer/vowen-ports.mts'

import { probeShimReadiness } from '../../../../../../.vowen/scripts/ai/bridge/readiness.mts'
import {
  CLAUDE_BRIDGE_RELATIVE_PATH,
  CODEX_BRIDGE_RELATIVE_PATH,
} from '../../../../../../.vowen/scripts/paths/ai-bridge.mts'

export { CODEX_SHIM_PORT, CLAUDE_SHIM_PORT }

interface ShimSpec {
  readonly name: string
  readonly port: number
  readonly scriptPath: string
}

function shimSpecs(): readonly ShimSpec[] {
  const root = findRepoRoot(import.meta.url)
  return [
    {
      name: 'codex-shim',
      port: CODEX_SHIM_PORT,
      scriptPath: path.join(root, CODEX_BRIDGE_RELATIVE_PATH),
    },
    {
      name: 'claude-code-shim',
      port: CLAUDE_SHIM_PORT,
      scriptPath: path.join(root, CLAUDE_BRIDGE_RELATIVE_PATH),
    },
  ]
}

function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms))
}

export function spawnShimDetached(spec: ShimSpec): void {
  spawnDetachedServer(spec.scriptPath, [`--port=${spec.port}`])
}

async function ensureShim(
  spec: ShimSpec,
  deadline: number,
): Promise<string | undefined> {
  try {
    if (!statSync(spec.scriptPath).isFile()) {
      return `[ai-shim-start] ${spec.name} unavailable: launch file missing at ${spec.scriptPath}; restore the vowen payload`
    }
  } catch (error) {
    const missing =
      error !== null &&
      typeof error === 'object' &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    return `[ai-shim-start] ${spec.name} unavailable: launch file ${missing ? 'missing' : 'unreadable'} at ${spec.scriptPath}; restore the vowen payload`
  }
  const urlBudget = () =>
    Math.max(0, Math.min(SHIM_PROBE_TIMEOUT_MS, deadline - performance.now()))
  const initial = await probeShimReadiness(spec.port, urlBudget())
  if (initial === 'ready') {
    return undefined
  }
  if (initial !== 'unreachable') {
    return `[ai-shim-start] ${spec.name} unavailable on :${spec.port}: health ${initial}; check shim credentials and service status`
  }
  try {
    spawnShimDetached(spec)
  } catch {
    return `[ai-shim-start] ${spec.name} startup failed on :${spec.port}; check launch file ${spec.scriptPath}`
  }
  while (performance.now() < deadline) {
    const readiness = await probeShimReadiness(spec.port, urlBudget())
    if (readiness === 'ready') {
      return undefined
    }
    if (readiness === 'unavailable') {
      return `[ai-shim-start] ${spec.name} unavailable on :${spec.port}: health ${readiness}; check shim credentials and service status`
    }
    const remaining = deadline - performance.now()
    if (remaining > 0) {
      await sleep(Math.min(SPAWN_POLL_INTERVAL_MS, remaining))
    }
  }
  return `[ai-shim-start] ${spec.name} starting on :${spec.port}; readiness unconfirmed after ${SPAWN_WAIT_BUDGET_MS}ms; check service status`
}

export const hook = defineHook({
  check: async () => {
    const deadline = performance.now() + SPAWN_WAIT_BUDGET_MS
    const pending: Array<Promise<string | undefined>> = []
    for (const spec of shimSpecs()) {
      pending.push(ensureShim(spec, deadline))
    }
    const failures = (await Promise.all(pending)).filter(
      failure => failure !== undefined,
    )
    return failures.length === 0 ? undefined : notify(failures.join('; '))
  },
  event: 'SessionStart',
  type: 'nudge',
})

void runHook(hook, import.meta.url)
