#!/usr/bin/env node
// Claude Code UserPromptSubmit hook — agent-orphan-sweep-nudge.
//
// Surfaces the janitor when abandoned agent session trees are holding real
// memory: `node .vowen/scripts/agent-orphan-sweep.mts --fix`.
//
// WHY THIS LEAK IS INVISIBLE. Every vowen AI spawn carries a 120-second
// timeout, but the timer lives in the PARENT. When the parent dies first the
// timer dies with it, and the child is reparented to init with nothing left to
// reap it. From there no layer can detect the problem, because no layer has a
// dead peer to observe: the browser's client (an MCP server) is alive, the MCP
// server's client (the agent host) is alive, and the agent host is merely
// idle. Idle is not an error. The tree simply stays resident forever.
//
// Measured in one session: 14 abandoned trees, 120 processes, 10.01 GB — after
// the host had already been driven into exhaustion and hard-reset once, an
// event that erased its own evidence (`vm.swapusage` back to `0.00M`, empty
// jetsam log).
//
// WHY UserPromptSubmit. The leak belongs to no tool call. It is not caused by
// the command that finally fails, it is what was already resident when that
// command ran, so PreToolUse blames the wrong thing and PostToolUse runs after
// the damage. This event is the one moment that sees accumulated state before
// the next unit of work commits to it.
//
// WHY A NUDGE AND NOT A SWEEP. Killing processes is not something a hook
// should do behind the operator's back on every prompt: the selection is a
// heuristic, and a wrong kill costs work. The hook reports; the operator, or
// an agent reading the nudge, runs the sweep.
//
// Never blocks.

import process from 'node:process'

import { defineHook, notify, runHook } from '../_shared/guard.mts'

import {
  DEFAULT_MIN_AGE_MINUTES,
  planSweep,
  readProcessTable,
} from '../../../../../../.vowen/scripts/agent-orphan-sweep.mts'

/**
 * Switches the nudge off without touching the sweeper itself.
 */
export const ORPHAN_SWEEP_NUDGE_ENV = 'VOWEN_ORPHAN_SWEEP_NUDGE'

export function nudgeIsOff(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[ORPHAN_SWEEP_NUDGE_ENV] === 'off'
}

/**
 * Below this, a sweep is not worth a line. Recovering 200 MB is real but not
 * urgent, and a watchdog that reports every small number teaches the reader to
 * skip it — at which point it no longer works for the large ones.
 */
export const REPORT_FLOOR_GB = 1

export const hook = defineHook({
  /* c8 ignore start - check() reads the live process table */
  check: async () => {
    if (nudgeIsOff()) {
      return undefined
    }
    const entries = readProcessTable()
    if (!entries.length) {
      return undefined
    }
    const plan = planSweep(entries, DEFAULT_MIN_AGE_MINUTES, process.pid)
    const reclaimableGb = plan.reclaimedMb / 1024
    if (reclaimableGb < REPORT_FLOOR_GB) {
      // Silent on the ordinary case: a clean process table must not cost a
      // line per prompt.
      return undefined
    }
    return notify(
      `agent-orphan-sweep-nudge: ${plan.roots.length} abandoned agent session(s) ` +
        `holding ${reclaimableGb.toFixed(1)}GB across ${plan.treePids.size} ` +
        'processes. Reclaim: `node .vowen/scripts/agent-orphan-sweep.mts --fix`',
    )
  },
  /* c8 ignore stop */
  event: 'UserPromptSubmit',
  type: 'nudge',
})

void runHook(hook, import.meta.url)
