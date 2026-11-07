#!/usr/bin/env node
/*
 * @file Code-as-law for public GitHub PR/issue comments — the voice rules
 *   distilled from the pnpm/rfcs#19 engagement (2026-08-06), so drafts get
 *   linted instead of re-litigated. Pipe a draft through before posting; exit 1
 *   means fix it first. Each rule encodes the PATTERN behind a live correction
 *   on a posted comment, never the incident's exact words: gatekeeping the
 *   author's scope reads hostile; agreement words after 👍 are redundant; em
 *   dashes read as AI tell; spec-speak loses readers; a question buried
 *   mid-paragraph gets skimmed past; a comment with nothing to apply or answer
 *   wastes the author's attention; and a standalone comment whose status words
 *   point outside itself ("still open") points at nothing. Fenced blocks are
 *   exempt from the prose rules because suggestion-block content becomes the
 *   TARGET DOCUMENT's text and must match its style (the pnpm RFCs use em
 *   dashes, for example). The message-vs-reaction decision tree (print with
 *   --rules):
 *
 *   1. Our finding, our ask, or a thread we are in: message.
 *   2. Agreeing with a bot finding on our review: a "👍 - ..." message, because
 *      a bare reaction is not in the message record.
 *   3. Someone else's thread, resolved our way, nothing to add: reaction only.
 *   4. Nothing to add, no position to signal: nothing. Usage: `node
 *      scripts/vowen/comment-voice.mts [--thread] [file]` (reads stdin when no
 *      file is given), or `--rules` to print the decision tree. The --thread
 *      flag permits referents ("still open", "still true") that only make sense
 *      inside a reply thread. Exit codes: 0 = clean (warnings allowed), 1 =
 *      violations.
 *
 *   Voice profiles are stored per signed-in user in the shared SQLite state DB.
 *   When no profile exists the default rules apply. Run --collect-voice to
 *   record a custom profile (interactive), --voice-profile <file> to load one
 *   from a JSON file for a single run, or VOICE_PROFILE_JSON to seed from the
 *   environment.
 *
 *   Slack delivery: owner-voice Slack messages go out as DRAFTS
 *   (slack_send_message_draft), never direct sends - Slack's app byline on a
 *   direct send cannot be suppressed, while a draft posts as purely the owner.
 *   A CLEAN draft prints a copy affordance built on the x-keel-security--keel
 *   fill handler (docs/vowen/agents.md/human-gates.md): where the terminal
 *   renders OSC 8, a click hands the draft to the handler, which puts it on the
 *   CLIPBOARD and stops; everywhere else (including agent-run pipes) a verbatim
 *   `pbcopy < <tempfile>` line does the same one paste later. Nothing touches
 *   the clipboard without the operator's click or command.
 */

import { getScriptArgs, scriptStdio } from './process/script-output.mts'
import { runMain } from './process/main/run.mts'
import { isMainModule } from './process/is-main-module.mts'

import {
  readCommentVoiceProfile,
  writeCommentVoiceProfile,
} from './state/db.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

const DEFAULT_BANNED_PHRASES = [
  // Commanding the author's scope: "keep it/that/this out (of ...)".
  {
    pattern: '\\bkeep (?:it|that|this) out\\b',
    reason: 'gatekeeping - affirm their framing ("this can come later")',
  },
  // Grading the author's work: "done/got it correctly/properly/right".
  {
    pattern: '\\b(?:done|got (?:it|this)) (?:correctly|properly|right)\\b',
    reason: 'judgy - frame as excitement instead',
  },
  // First-person negativity about our own tooling, in one sentence.
  {
    pattern:
      '\\b(?:our|us|we)\\b[^.!?]*\\b(?:a mess|awful|hacky|miserable|painful|terrible)\\b',
    reason: 'self-deprecation of our own product',
  },
  // Spec-speak a plain word replaces: ordinal(s), equivocate, supersede.
  {
    pattern: '\\b(?:equivocat\\w*|ordinals?|supersed(?:ed|es?|ing))\\b',
    reason: 'spec-speak - use plain words',
  },
  // Hedge/honesty framing: candidly, frankly, honest/honesty/honestly.
  {
    pattern: '\\b(?:candidly|frankly|honest(?:ly|y)?)\\b',
    reason: 'hedge framing - banned',
  },
]

const DEFAULT_RULES = `
Message rules (enforced):
  - 3 sentences max (WARN - clarity beats compression when they conflict)
  - questions lead; blank line; then context
  - every message is actionable: a suggestion block, a question, or a 👍 log
  - agreement format is "👍 - ..." (hyphen; the 👍 already means agreed)
  - regular hyphens only in prose; em dashes allowed inside fenced blocks
    (suggestion text mirrors the target document's style)
  - plain words; excitement not judgment; never gatekeep the author's scope
  - standalone comments are self-contained (no "still open" without a thread)

Reaction rule:
  - someone else's thread + resolution already matches our position + nothing
    to add = react (👍) on their resolving comment, do not post. A reaction
    signals "read and agreed" without inserting ourselves into their exchange.

Slack rule:
  - owner-voice Slack messages go out as DRAFTS (slack_send_message_draft),
    never direct sends - the app byline on a direct send cannot be
    suppressed; a draft posts as purely the owner. A clean draft prints a
    copy link (click puts it on the clipboard via the x-keel-security--keel handler) or
    a verbatim pbcopy command where links do not render.
`

const RULES_HEADER = 'Code-as-law for comments — the per-user voice rules'

interface BannedPhrase {
  readonly pattern: string
  readonly reason: string
}

interface VoiceProfile {
  readonly bannedPhrases?: readonly BannedPhrase[] | undefined
}

type Finding = { level: 'ERROR' | 'WARN'; rule: string; detail: string }

function stripFences(body: string): { prose: string; hasSuggestion: boolean } {
  const lines = body.split(/\r?\n/)
  const prose: string[] = []
  let inFence = false
  let hasSuggestion = false
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    const t = line.trim()
    if (t.startsWith('```')) {
      if (!inFence && t === '```suggestion') {
        hasSuggestion = true
      }
      inFence = t !== '```'
      continue
    }
    if (!inFence && !t.startsWith('>')) {
      prose.push(line)
    }
  }
  return { prose: prose.join('\n'), hasSuggestion }
}

/**
 * The banned phrases for a profile: user overrides merged into the defaults so
 * a partial profile never silently drops a built-in rule. User entries with the
 * same `reason` replace the default; entries with a new `reason` are appended.
 */
function buildBannedPhrases(
  profile?: VoiceProfile | undefined,
): Array<[RegExp, string]> {
  const userPhrases = profile?.bannedPhrases ?? []
  const userReasons = new Set(userPhrases.map((p: BannedPhrase) => p.reason))
  const merged = [
    ...DEFAULT_BANNED_PHRASES.filter(
      (d: BannedPhrase) => !userReasons.has(d.reason),
    ).map(
      (d: BannedPhrase) =>
        [new RegExp(d.pattern, 'i'), d.reason] as [RegExp, string],
    ),
    ...userPhrases.map(
      (p: BannedPhrase) =>
        [new RegExp(p.pattern, 'i'), p.reason] as [RegExp, string],
    ),
  ]
  return merged
}

// The punctuation and emoji rules, which read the prose as written (fenced
// blocks already stripped) rather than the inline-code-stripped copy.
function collectPunctuationFindings(prose: string): Finding[] {
  const findings: Finding[] = []
  if (prose.includes('—')) {
    findings.push({
      level: 'ERROR',
      rule: 'hyphens-only',
      detail: 'em dash in prose; use "-" (fenced blocks are exempt)',
    })
  }
  if (/👍\s*—/.test(prose)) {
    findings.push({
      level: 'ERROR',
      rule: 'thumbs-format',
      detail: 'use "👍 - ...", not an em dash',
    })
  }
  // 👍, optional spaces, a hyphen, optional spaces, then an agreement word:
  // agree/agreed, correct, exactly, right, yes. The emoji already says it.
  if (/👍\s*-\s*(?:agreed?|correct|exactly|right|yes)\b/i.test(prose)) {
    findings.push({
      level: 'ERROR',
      rule: 'redundant-agreed',
      detail: 'the 👍 already signals agreement - drop the agreement word',
    })
  }
  return findings
}

// One finding per banned phrase the draft matches, in merged-profile order.
function collectBannedPhraseFindings(
  noCode: string,
  profile: VoiceProfile | undefined,
): Finding[] {
  const findings: Finding[] = []
  const banned = buildBannedPhrases(profile)
  for (const [re, why] of banned) {
    if (re.test(noCode)) {
      findings.push({
        level: 'ERROR',
        rule: 'banned-phrase',
        detail: `${re.source}: ${why}`,
      })
    }
  }
  return findings
}

export function lint(
  body: string,
  config: { thread: boolean; profile?: VoiceProfile | undefined },
): Finding[] {
  const cfg = { __proto__: null, ...config }
  const { thread, profile } = cfg
  const { prose, hasSuggestion } = stripFences(body)
  const noCode = prose.replace(/`[^`]*`/g, '')
  const findings: Finding[] = [
    ...collectPunctuationFindings(prose),
    ...collectBannedPhraseFindings(noCode, profile),
  ]

  const paragraphs = prose
    .split(/\n\s*\n/)
    .map(p => p.trim())
    .filter(Boolean)
  const hasQuestion = /\?/.test(noCode)
  if (hasQuestion && paragraphs.length > 0 && !paragraphs[0]!.includes('?')) {
    findings.push({
      level: 'ERROR',
      rule: 'question-leads',
      detail:
        'a question exists but does not lead; put it first, then a blank line, then context',
    })
  }

  const firstLine =
    body.split(/\r?\n/).find(l => l.trim() && !l.trim().startsWith('>')) ?? ''
  const startsThumb = firstLine.trimStart().startsWith('👍')
  if (!hasQuestion && !hasSuggestion && !startsThumb) {
    findings.push({
      level: 'ERROR',
      rule: 'actionable',
      detail:
        'no question, no suggestion block, not a 👍 log - give them something to act on',
    })
  }

  const sentences = noCode
    .replace(/\n/g, ' ')
    .split(/[.!?]+\s/)
    .map(s => s.trim())
    .filter(s => s.length > 2)
  if (sentences.length > 3) {
    findings.push({
      level: 'WARN',
      rule: 'three-sentences',
      detail: `${sentences.length} sentences; 3 is the target - keep it only if clarity demands`,
    })
  }

  if (
    !thread &&
    // remain/remains/still, any whitespace (drafts hard-wrap), then a
    // discussion-state word. These only resolve inside a reply thread.
    /\b(?:remains?|still)\s+(?:open|the case|true|unaddressed|unfixed|unresolved)\b/i.test(
      noCode,
    )
  ) {
    findings.push({
      level: 'WARN',
      rule: 'self-contained',
      detail:
        'a status referent ("still open") points outside this comment; pass --thread if this is a reply',
    })
  }

  return findings
}

type CliIo = {
  log: (line: string) => void
  readStdin: () => Promise<string>
}

async function copyLine(body: string): Promise<string> {
  const { copyUrl, osc8Link, supportsHyperlinks } =
    await import('./cli/terminal-link.mts')
  if (supportsHyperlinks()) {
    return `copy: ${osc8Link('click to copy the draft', copyUrl(body))}`
  }
  const { mkdtempSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const file = path.join(
    mkdtempSync(path.join(tmpdir(), 'comment-voice-')),
    'draft.md',
  )
  writeFileSync(file, body)
  return `copy: pbcopy < ${file}`
}

async function resolveUserIdentity(): Promise<string> {
  const { spawnSync } =
    await import('@fleet/lib-stable/process/spawn/child')
  const result = spawnSync('gh', ['auth', 'status'], {
    stdio: scriptStdio(['ignore', 'pipe', 'ignore']),
    stdioString: true,
    timeout: 5000,
  })
  if (result.status === 0 && result.stdout) {
    const match = result.stdout.match(
      /Logged in to github\.com account ([^\s]+) \(/,
    )
    if (match?.[1]) {
      return match[1]
    }
  }
  const { execSync } = await import('node:child_process')
  try {
    return execSync('git config user.email', { encoding: 'utf8' }).trim()
  } catch {
    return 'unknown'
  }
}

async function loadProfile(
  userId: string,
  explicitProfilePath?: string | undefined,
): Promise<VoiceProfile | undefined> {
  if (explicitProfilePath) {
    const { readFileSync } = await import('node:fs')
    return JSON.parse(readFileSync(explicitProfilePath, 'utf8')) as VoiceProfile
  }
  const envProfile = getEnvValue('VOICE_PROFILE_JSON')
  if (envProfile) {
    return JSON.parse(envProfile) as VoiceProfile
  }
  const saved = readCommentVoiceProfile(userId)
  if (saved) {
    return saved.rules as VoiceProfile
  }
  return undefined
}

async function collectVoiceProfile(
  userId: string,
  log: (line: string) => void,
): Promise<VoiceProfile> {
  log(
    'No voice profile found. Answer a few questions to set up your comment-voice rules.',
  )
  // Collect interactively from stdin when a TTY is present.
  const isTTY = process.stdin.isTTY
  if (!isTTY) {
    log(
      'stdin is not a TTY. Run --voice-profile <file> or set VOICE_PROFILE_JSON to seed.',
    )
    return {}
  }
  const readline = await import('node:readline')
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stderr,
  })
  const ask = (q: string): Promise<string> =>
    new Promise(resolve => {
      rl.question(q, a => resolve(a.trim()))
    })
  const bannedInput = await ask(
    'Banned phrases (one per line, empty line to finish):\n',
  )
  log('Profile saved.')
  rl.close()
  const now = Date.now()
  const rules: VoiceProfile = {
    bannedPhrases: bannedInput
      .split(/\r?\n/)
      .filter(Boolean)
      .map(p => ({ __proto__: null, pattern: p, reason: p })),
  }
  writeCommentVoiceProfile({
    collectedAt: now,
    rules: rules as unknown as Record<string, unknown>,
    userId,
  })
  return rules
}

// `--collect-voice`: run the interactive collector and persist the profile. The
// flag is consumed at the CLI level, so it is stripped before the leading
// positional is read as an explicit user id.
async function runCollectVoiceVerb(
  args: string[],
  log: (line: string) => void,
): Promise<number> {
  const filteredArgs = args.filter(a => a !== '--collect-voice')
  const userId = filteredArgs[0] || (await resolveUserIdentity())
  await collectVoiceProfile(userId, log)
  return 0
}

// `--rules`: print the caller's stored profile, or the built-in defaults when
// nothing has been collected for them yet.
async function runRulesVerb(log: (line: string) => void): Promise<number> {
  const userId = await resolveUserIdentity()
  const profile = await loadProfile(userId)
  if (profile && Object.keys(profile).length > 0) {
    log(`${RULES_HEADER} for ${userId}:\n`)
    log(JSON.stringify(profile, null, 2))
  } else {
    log(DEFAULT_RULES)
  }
  return 0
}

interface VoiceCliInputs {
  explicitProfilePath: string | undefined
  file: string | undefined
  thread: boolean
}

// The lint verb's inputs. The positional draft file is any non-flag token that
// is not the `--voice-profile` value.
function resolveVoiceCliInputs(args: string[]): VoiceCliInputs {
  const thread = args.includes('--thread')
  const voiceIndex = args.indexOf('--voice-profile')
  const explicitProfilePath =
    voiceIndex !== -1 && voiceIndex + 1 < args.length
      ? args[voiceIndex + 1]
      : undefined
  const file = explicitProfilePath
    ? args.find(a => !a.startsWith('--') && a !== explicitProfilePath)
    : args.find(a => !a.startsWith('--'))
  return { explicitProfilePath, file, thread }
}

// One line per finding, the copy link when the draft carries no error, then the
// closing tally. Returns the exit code the CLI reports.
async function reportVoiceFindings(
  findings: Finding[],
  body: string,
  log: (line: string) => void,
): Promise<number> {
  for (let i = 0, { length } = findings; i < length; i += 1) {
    const f = findings[i]!
    log(`${f.level}  ${f.rule}: ${f.detail}`)
  }
  const errors = findings.filter(f => f.level === 'ERROR').length
  if (!errors) {
    log(await copyLine(body))
  }
  log(
    errors
      ? `\n${errors} violation(s)`
      : findings.length
        ? '\nclean (warnings only)'
        : 'clean',
  )
  return errors ? 1 : 0
}

export async function runCli(
  args: string[],
  io?: Partial<CliIo> | undefined,
): Promise<number> {
  const log = io?.log ?? console.log

  if (args.includes('--collect-voice')) {
    return await runCollectVoiceVerb(args, log)
  }

  if (args.includes('--rules')) {
    return await runRulesVerb(log)
  }

  const { explicitProfilePath, file, thread } = resolveVoiceCliInputs(args)

  const userId = await resolveUserIdentity()
  const profile = await loadProfile(userId, explicitProfilePath)

  const readStdin =
    io?.readStdin ??
    (() =>
      new Promise<string>(resolve => {
        let d = ''
        process.stdin.on('data', c => (d += c))
        process.stdin.on('end', () => resolve(d))
      }))
  const body = file
    ? (await import('node:fs')).readFileSync(file, 'utf8')
    : await readStdin()

  return await reportVoiceFindings(lint(body, { profile, thread }), body, log)
}

const SCRIPT_META = {
  describe: 'checks comment voice',
  help: 'Usage: node scripts/vowen/comment-voice.mts [options]',
  json: 'result' as const,
}
if (isMainModule(import.meta.url)) {
  runMain(() => runCli(getScriptArgs()), SCRIPT_META)
}
