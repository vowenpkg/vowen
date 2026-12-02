// Claude Code UserPromptSubmit hook — ai-balancer mid-session healer.
//
// Every balancer starter is SessionStart-only, so a proxy that dies mid-session
// stays dead for the rest of it. The session then points ANTHROPIC_BASE_URL at
// a closed port and every request fails with ConnectionRefused, which reads as
// a Claude Code outage rather than a local daemon that exited — observed as a
// session burning eight retries against :7778 with nothing listening.
//
// UserPromptSubmit is the only event that can fix it. A refused connection
// produces no tool call, so PreToolUse and PostToolUse never fire; Stop runs
// after the turn already failed. This event runs on the path TO the API call,
// which is the one moment a heal still helps.
//
// Cost is a loopback probe per prompt: about a millisecond when the balancer is
// up, and less when it is down, because a closed port refuses immediately.
//
// Never blocks. A balancer that cannot be revived costs the offload, not the
// turn, exactly as the SessionStart starter fails closed.

// @dispatch-snapshot-exclude

import process from 'node:process'

import { isAiBalancerEnabled } from '../_shared/balancer/detect.mts'
import { defineHook, notify, runHook } from '../_shared/guard.mts'

import { livenessReason } from '../../../../../../.vowen/scripts/balancer/liveness.mts'
import {
  ensureBalancerHealthy,
  observeLiveness,
} from '../../../../../../.vowen/scripts/ai/balancer/probe.mts'
import { reviveViaService } from '../../../../../../.vowen/scripts/ai/balancer/service/index.mts'

/**
 * The env var that switches the watchdog off on its own, without turning the
 * whole balancer setup off. For an operator who wants the SessionStart start
 * but not a per-prompt probe.
 */
export const WATCHDOG_MODE_ENV = 'AI_BALANCER_WATCHDOG'

export function watchdogIsOff(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[WATCHDOG_MODE_ENV] === 'off'
}

export const hook = defineHook({
  /* c8 ignore start - check() drives a real port and a real spawn */
  check: async () => {
    // `off` means plain Anthropic: no aliases, no base-URL rewrite, and so
    // nothing to heal. Reviving a proxy the session is not pointed at would
    // start a daemon nobody talks to.
    if (!isAiBalancerEnabled() || watchdogIsOff()) {
      return undefined
    }
    if (await ensureBalancerHealthy({ revive: reviveViaService })) {
      // Silent on pass: a healthy balancer is the ordinary case, and a line per
      // prompt would be noise.
      return undefined
    }
    // Name WHY it could not be revived. "Down" and "wedged but still holding
    // the port" need different operator actions, and a single generic line
    // sends the reader to the wrong one.
    const observed = await observeLiveness()
    const reason = livenessReason(observed)
    return notify(
      'ai-balancer-watchdog: the balancer did not come back; this turn ' +
        `routes provider-direct${reason ? ` (${reason})` : ''}.`,
    )
  },
  /* c8 ignore stop */
  event: 'UserPromptSubmit',
  type: 'nudge',
})

void runHook(hook, import.meta.url)
