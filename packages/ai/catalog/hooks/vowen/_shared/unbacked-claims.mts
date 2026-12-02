// Shared detection for unbacked success claims consumed by turn-end nudges.
//
// The vowen rule (CLAUDE.md "Judgment & self-evaluation" → "Verify before you
// claim"): never assert "tests pass" / "builds" / "typechecks" / "lint passes"
// / "render verified" without a tool invocation THIS SESSION that ran or read it.
// A claim fires only when NONE of its backing-command patterns appear in any
// recorded shell invocation run this session.

import { commandsFor } from './shell/command.mts'
import { codexShellCommandFromEvent } from './exec-command-evidence.mts'
import {
  extractToolUseBlocks,
  readLines,
  resolveRoleAndContent,
  stripCodeFences,
} from './transcript.mts'

export interface InvocationSignal {
  // If set, the invocation backs the claim only when one of these appears in
  // its parsed args (a subcommand like `test`, or a flag like `--test`);
  // omitted means the binary alone backs it.
  readonly args?: readonly string[] | undefined
  // The command binary (e.g. `cargo`, `pnpm`, `node`).
  readonly binary: string
}

export interface ClaimRule {
  // Bare-token substrings that, in ANY shell invocation this session, back the
  // claim (tool names like `vitest`; NOT command+arg parsing — that's `commands`).
  readonly backedBy: readonly RegExp[]
  // Matches the self-claim in the assistant's prose.
  readonly claim: RegExp
  // Parsed command invocations that back the claim — matched via the shell AST
  // parser (sees through `&&`/`|`/`;` and quoting), never a command-parsing regex.
  readonly commands?: readonly InvocationSignal[] | undefined
  // One-line hint.
  readonly hint: string
  // Category label.
  readonly label: string
}

/**
 * A claim that names whose finding it is. Attribution is the SANCTIONED form:
 * "the other agent reported the suite is green" is honest about its source, so
 * it is not a restated-as-mine assertion and does not need a receipt.
 *
 * Exported so the boundary between relaying and asserting is testable.
 */
export const ATTRIBUTED_RE =
  /\b(?:you (?:mentioned|said)|(?:he|it|she|they) (?:claim(?:ed|s)?|report(?:ed|s)?|said)|(?:a peer|another|the other|the) (?:agent|bot|run|session)\b[^.!?\n]{0,20}\b(?:claim(?:ed|s)?|report(?:ed|s)?|said)|according to|per (?:the|their) (?:message|report|run))/i

/**
 * The sentence of `text` containing `match`, so an attribution counts only
 * where it actually sits. A "they said" three paragraphs away does not excuse a
 * bare assertion here.
 *
 * Exported for tests.
 */
export function sentenceAround(text: string, index: number): string {
  const start = Math.max(
    text.lastIndexOf('.', index),
    text.lastIndexOf('\n', index),
  )
  const dot = text.indexOf('.', index)
  const newline = text.indexOf('\n', index)
  const ends = [dot, newline].filter(n => n !== -1)
  const end = ends.length ? Math.min(...ends) : text.length
  return text.slice(start + 1, end)
}

export const CLAIM_RULES: readonly ClaimRule[] = [
  {
    label: 'tests pass',
    claim:
      // Optional "all", then "test(s)" within 30 chars of pass/green/succeed variants.
      /\b(?:all )?tests?\b[^.!?\n]{0,30}\b(?:green|pass(?:ed|ing)?|succeed(?:ed)?)\b/i,
    backedBy: [/\bvitest\b/],
    commands: [
      { args: ['test'], binary: 'pnpm' },
      { args: ['--test'], binary: 'node' },
      { args: ['test', 'nextest'], binary: 'cargo' },
    ],
    hint: 'run the test command (`pnpm test` / `vitest run <file>` / `cargo test`) or qualify the claim',
  },
  {
    // A metric relayed from a peer agent, a task notification, or an earlier
    // context, restated as this session's finding. The number is what makes it
    // read as measured — "18563 passed" is a receipt, and a receipt has to come
    // from a command this session actually ran.
    //
    // Attribution is the sanctioned form and deliberately does NOT match: "the
    // other agent reports the suite is green" is honest about its source. What
    // is caught is the bare assertion.
    label: 'suite metric',
    claim:
      // A count next to a pass/green/fail verdict, or a "full/whole suite" verdict.
      /\b(?:\d{2,}\s+(?:fail(?:ed|ing)?|green|pass(?:ed|ing)?)|(?:entire|full|whole)\s+suite\b[^.!?\n]{0,20}\b(?:green|pass(?:ed|es|ing)?))\b/i,
    backedBy: [/\bvitest\b/],
    commands: [
      { args: ['test'], binary: 'pnpm' },
      { args: ['--test'], binary: 'node' },
      { args: ['test', 'nextest'], binary: 'cargo' },
    ],
    hint: 'run the suite yourself, or attribute it ("the other agent reported…") — a relayed count is a lead, not a receipt',
  },
  {
    // A commit, tag, or version bump is not a release — the registry is the
    // only source of truth for whether an artifact actually shipped.
    label: 'release published',
    claim:
      /\b(?:are|has been|have been|is|now|was|were)(?:\s+now)?\s+(?:published|released|shipped)\b|\b(?:i|we)\s+(?:have\s+)?(?:published|released|shipped)\b|\b(?:artifact|crate|package|release|v?\d+\.\d+\.\d+|version(?:\s+v?\d+(?:\.\d+){0,2})?)\s+(?:published|released|shipped)\b|\bnow live\b/i,
    backedBy: [],
    commands: [
      { args: ['view', 'info', 'show'], binary: 'npm' },
      { args: ['view', 'info'], binary: 'pnpm' },
      { args: ['search'], binary: 'cargo' },
      { args: ['api', 'release'], binary: 'gh' },
    ],
    hint: 'confirm on the registry (`npm view`/`pnpm view`, `cargo search`, `gh release view`/`gh api`, or a GHCR read) — a version-bump commit or tag push is not a publish',
  },
  {
    // Git state asserted with no read behind it. A peer agent's "everything is
    // pushed" was wrong the moment they said it, because the tree moved.
    label: 'git state',
    claim:
      /\b(?:all(?: of)? (?:it|the (?:commits?|work)|this)|everything)\b[^.!?\n]{0,30}\b(?:are |is |landed|on origin|pushed)\b|\bnothing (?:is )?(?:left|uncommitted|unpushed)\b/i,
    backedBy: [/\bgit\b/],
    commands: [
      {
        args: ['status', 'log', 'rev-list', 'rev-parse', 'diff'],
        binary: 'git',
      },
    ],
    hint: 'read the state (`git status` / `git rev-list --count origin/main..HEAD`) before asserting it',
  },
  {
    label: 'build succeeds',
    claim:
      // "build/builds/built" within 30 chars of succeed/clean/pass/work variants.
      /\bbuild(?:ed|s)?\b[^.!?\n]{0,30}\b(?:clean|pass(?:ed|es)?|succeed(?:ed|s)?|work(?:ed|s)?)\b/i,
    backedBy: [/\brolldown\b/],
    commands: [
      { args: ['build'], binary: 'pnpm' },
      { args: ['build', 'check'], binary: 'cargo' },
    ],
    hint: 'run the build (`pnpm build` / `cargo build`) or qualify the claim',
  },
  {
    label: 'typechecks',
    claim:
      // "typecheck(s)" within 20 chars of pass/clean, or the phrase "no type errors".
      /\b(?:type[- ]?checks?\b[^.!?\n]{0,20}\b(?:clean|pass(?:ed|es)?)|no type errors)\b/i,
    backedBy: [/\btsgo\b/, /\btsc\b/],
    commands: [
      { args: ['check'], binary: 'pnpm' },
      { args: ['check'], binary: 'cargo' },
    ],
    hint: 'run tsgo / `pnpm run check` / `cargo check` or qualify the claim',
  },
  {
    label: 'lint passes',
    // "lint/linting" within 25 chars of pass/clean/green variants.
    claim: /\blint(?:ing)?\b[^.!?\n]{0,25}\b(?:clean|green|pass(?:ed|es)?)\b/i,
    backedBy: [/\boxlint\b/],
    commands: [
      { args: ['lint', 'check'], binary: 'pnpm' },
      { args: ['clippy'], binary: 'cargo' },
    ],
    hint: 'run `pnpm run lint` / `cargo clippy` or qualify the claim',
  },
  {
    label: 'render verified',
    // A self-claim that the UI / popup / page was visually checked — "verified
    // the popup", "the UI renders correctly", "looks good on screen", "rendered
    // to PNG", "visually verified". Backed ONLY by an actual render this session.
    claim:
      // "visually verified" OR "verified <element>" OR "<element> looks good/renders correctly/verified" — three claim shapes.
      /\b(?:visually verif(?:ied|y)|verif(?:ied|y)\b[^.!?\n]{0,30}\b(?:pixels?|popup|render|screen|ui\b)|(?:page|popup|render(?:ed|s)?|screen|ui)\b[^.!?\n]{0,30}\b(?:looks? (?:correct|good|right)|renders? (?:correctly|fine)|verified))\b/i,
    backedBy: [
      /\bscreenshot\.mts\b/,
      /\brendering-chromium-to-png\b/,
      /\bplaywright\b/,
      /\bchromium\b/,
    ],
    hint: 'render the page to a PNG (rendering-chromium-to-png / screenshot.mts) and Read the pixels this session, or qualify the claim — bundle/build success is not visual verification',
  },
]

export interface UnbackedClaim {
  readonly label: string
  readonly hint: string
}

// Every shell invocation recorded across the whole session.
export function sessionShellCommandInvocations(
  transcriptPath: string | undefined,
): string[] {
  const lines = readLines(transcriptPath)
  const commands: string[] = []
  for (let i = 0, { length } = lines; i < length; i += 1) {
    let evt: unknown
    try {
      evt = JSON.parse(lines[i]!)
    } catch {
      continue
    }
    appendClaudeShellCalls(evt, commands)
    const command = codexShellCommandFromEvent(evt)
    if (command) {
      commands.push(command)
    }
  }
  return commands
}

function appendClaudeShellCalls(evt: unknown, commands: string[]): void {
  const resolved = resolveRoleAndContent(evt)
  if (!resolved || resolved.role !== 'assistant') {
    return
  }
  const tools = extractToolUseBlocks(resolved.content)
  for (let i = 0, { length } = tools; i < length; i += 1) {
    const tool = tools[i]!
    const command = tool.name === 'Bash' ? tool.input['command'] : undefined
    if (typeof command === 'string') {
      commands.push(command)
    }
  }
}

// Claims in `assistantText` that no shell invocation this session backs.
export function findUnbackedClaims(
  assistantText: string,
  shellCommands: readonly string[],
): UnbackedClaim[] {
  const text = stripCodeFences(assistantText)
  const joined = shellCommands.join('\n')
  const out: UnbackedClaim[] = []
  for (let i = 0, { length } = CLAIM_RULES; i < length; i += 1) {
    const rule = CLAIM_RULES[i]!
    const hit = rule.claim.exec(text)
    if (!hit) {
      continue
    }
    // Attributed in its own sentence: relaying, not asserting.
    if (ATTRIBUTED_RE.test(sentenceAround(text, hit.index))) {
      continue
    }
    const backed =
      rule.backedBy.some(re => re.test(joined)) ||
      !!rule.commands?.some(sig =>
        shellCommands.some(cmd =>
          commandsFor(cmd, sig.binary).some(
            c => !sig.args || sig.args.some(a => c.args.includes(a)),
          ),
        ),
      )
    if (!backed) {
      out.push({ label: rule.label, hint: rule.hint })
    }
  }
  return out
}
