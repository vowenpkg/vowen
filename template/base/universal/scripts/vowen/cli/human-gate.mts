/**
 * @file The ONE shape for prompting the human when an automated flow reaches
 *   a gate only they can clear: browser auth, a 2FA challenge, a hook
 *   authorization phrase, a staged-publish approve. Improvised asks made the
 *   operator re-parse a novel prompt every time; this module fixes the shape
 *   so every gate reads identically:
 *   🖐  HUMAN GATE — <name> [i/N]
 *   Need: <what is blocked, one short sentence>
 *   Mind: <one short clause, ONLY when a restriction shapes the lanes>
 *   You: <the exact command or phrase the human runs or types>
 *   Agent: <what to say so the agent drives the SAME command>
 *   Then: <what resumes once the gate clears>
 *   Pithy is the law: every line is one short line, and the rationale lives
 *   in docs/vowen/agents.md/human-gates.md, never in the block. Both lanes
 *   are ALWAYS printed; when no agent lane exists (authorization phrases
 *   count only from a human turn), the agent lane says so instead of vanishing.
 *   Lanes run the SAME non-interactive-capable command (a router that passes
 *   through on a real TTY and runs under a PTY without one) so no gate ever
 *   juggles "that won't work here, do this instead". Pure formatting plus a
 *   catalog of the canonical gates; a mirror test asserts the shape and the
 *   per-line budget.
 */

/**
 * A single human-only decision point in an otherwise scripted flow.
 */
import { toCopyLink } from './terminal-link.mts'

export interface HumanGate {
  /**
   * Short scannable label, e.g. `npm auth`, `push grant`.
   */
  name: string
  /**
   * What is blocked and why — one sentence.
   */
  need: string
  /**
   * Lane A: the exact command/phrase the human runs or types themselves.
   */
  humanLane: string
  /**
   * Lane B: what the human says to have the agent drive it (the agent opens
   * their browser and waits). Undefined when no agent lane can exist; then
   * `agentLaneUnavailable` must say why.
   */
  agentLane?: string | undefined
  /**
   * Honest reason lane B is absent — printed in its place, never omitted.
   */
  agentLaneUnavailable?: string | undefined
  /**
   * The active guard or restriction that shapes the lanes (devEngines veto,
   * no-TTY `!` input, sanctioned-browser law, phrase provenance). Printed so
   * the operator never picks a lane a guard would block.
   */
  mind?: string | undefined
  /**
   * What resumes once the gate clears — the cost of ignoring it.
   */
  resumes: string
}

/**
 * Render one gate in the canonical shape. `index`/`total` (1-based) chain
 * multiple gates into a numbered queue so the operator sees the whole path
 * to unblocked, not one ask at a time.
 */
export function formatHumanGate(
  gate: HumanGate,
  options?:
    | { index?: number | undefined; total?: number | undefined }
    | undefined,
): string[] {
  const opts = { __proto__: null, ...options } as {
    index?: number | undefined
    total?: number | undefined
  }
  const position =
    opts.index && opts.total ? ` [${opts.index}/${opts.total}]` : ''
  const laneB =
    gate.agentLane ??
    `no agent lane — ${gate.agentLaneUnavailable ?? 'this step is human-only'}`
  const lines = [
    `🖐  HUMAN GATE — ${gate.name}${position}`,
    `  Need: ${gate.need}`,
  ]
  if (gate.mind) {
    lines.push(`  Mind: ${gate.mind}`)
  }
  // `Then:` carries the resume on its own line. Folded into the agent lane it
  // ran two sentences together with no punctuation between them, so the lane
  // and what resumes read as one garbled clause.
  lines.push(
    `  You: ${gate.humanLane}`,
    `  Agent: ${laneB}`,
    `  Then: ${gate.resumes}`,
  )
  return lines
}

/**
 * Render a queue of gates, numbered in the order they must clear.
 */
export function formatHumanGateQueue(gates: HumanGate[]): string[] {
  const lines: string[] = []
  for (let i = 0, { length } = gates; i < length; i += 1) {
    if (i > 0) {
      lines.push('')
    }
    lines.push(...formatHumanGate(gates[i]!, { index: i + 1, total: length }))
  }
  return lines
}

/**
 * Canonical gate: local npm auth is missing or expired (whoami 401). Both
 * lanes run the SAME command — the keel auth router, which passes through
 * on a real TTY and runs under a PTY without one. The command is cd-anchored
 * to a repo that HAS the router; a bare relative path dies MODULE_NOT_FOUND
 * anywhere else.
 */
export function npmAuthGate(repoPath: string, resumes: string): HumanGate {
  const command = `cd ${repoPath} && node scripts/vowen/npm/auth/run.mts login`
  return {
    agentLane:
      'say "log me in" — I run the same login through its PTY; your browser ' +
      'opens for the OAuth + OTP.',
    humanLane: `type \`! ${command}\``,
    mind: 'raw `npm login` dies without a TTY; the router survives both lanes.',
    name: 'npm auth',
    need: 'the local npm token is missing or expired (`npm whoami` → 401).',
    resumes,
  }
}

/**
 * Canonical gate: gh auth is missing, expired (8-hour age cap), or short a
 * scope. Both lanes run the SAME command — `pnpm gh login`, the
 * keel's canonical browser flow (keyring, ssh, workflow scope). gh prints a
 * one-time device code either way; approval happens in the operator's
 * browser.
 */
export function ghAuthGate(repoPath: string, resumes: string): HumanGate {
  const command = `cd ${repoPath} && pnpm gh login`
  return {
    agentLane:
      'say "run the gh login" — I relay the one-time code; you approve it in ' +
      'your browser.',
    humanLane: `type \`! ${command}\``,
    mind: 'browser auth to the OS keyring only — never a pasted token.',
    name: 'gh auth',
    need: 'the keyring gh token is missing, expired, or short a scope.',
    resumes,
  }
}

/**
 * Canonical gate: a guarded push needs its authorization phrase. Phrases are
 * human-only artifacts — the scanner matches transcript role provenance, so
 * there is no agent lane by design.
 */
export function pushGrantGate(
  phrase: string,
  what: string,
  resumes: string,
): HumanGate {
  return {
    agentLaneUnavailable: 'phrases count only when you type them in a turn.',
    // `toCopyLink` makes the phrase a click-to-copy hyperlink where the
    // terminal renders OSC 8, and leaves it verbatim everywhere else. Clicking
    // types it into the prompt; the operator's Enter still submits, which is
    // what keeps role provenance meaningful. See _shared/terminal-link.mts.
    humanLane: `type exactly: ${toCopyLink(phrase)}`,
    name: 'push grant',
    need: `${what} is queued behind a push guard.`,
    resumes,
  }
}

/**
 * Canonical gate: promote a staged publish. Same command both lanes — the
 * approve pipeline already routes stage ops through pnpm and the promotion
 * through npm behind a PTY, so it survives the agent's TTY-less context and
 * the operator's terminal alike. The 2FA challenge lands in the operator's
 * browser either way: the agent can drive, only the human authenticates.
 */
export function approveGate(
  approveCommand: string,
  repoPath: string,
  resumes: string,
): HumanGate {
  return {
    agentLane:
      'say "run the approve" — I run the same command through its PTY; the ' +
      '2FA challenge opens in your browser.',
    humanLane: `type \`! ${approveCommand}\` from ${repoPath}`,
    mind:
      'staged entries are maintainer-visible only; the pipeline ' +
      'identity-checks first.',
    name: 'publish approve',
    need: 'a staged publish is byte-verified and waiting on promotion.',
    resumes,
  }
}

/**
 * Canonical gate: an attended browser bridge step (typed read/apply, a
 * profile sign-in) that needs the operator's window state or presence.
 */
export function browserSessionGate(
  need: string,
  humanLane: string,
  agentLane: string,
  resumes: string,
): HumanGate {
  return {
    agentLane,
    humanLane,
    mind: 'a challenge means pause, never retry.',
    name: 'browser session',
    need,
    resumes,
  }
}
