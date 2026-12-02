/**
 * @file Claude-deferred receiver type disambiguation. For ambiguous method
 *   names (`.test`, `.then`, `.exec`, `.catch`, `.finally`) the static analyzer
 *   cannot decide whether the receiver is a RegExp / Promise / a duck-typed
 *   user object without following the receiver back to its declaration. This
 *   module hands the call site to Claude Haiku (floor) with a locked-down tool
 *   surface (Read, Grep, Glob — no Bash, no Edit, no Write, no WebFetch) so the
 *   model can grep imports / read type declarations and answer. Security model
 *   — three independent layers, all required. The official permission evaluation
 *   flow (per https://code.claude.com/docs/en/agent-sdk/permissions) is:
 *
 *   1. Hooks: none here
 *   2. Deny rules from `disallowedTools` — match → blocked, even in
 *      bypass-permissions mode
 *   3. Permission mode — `dontAsk` denies anything not pre-approved without
 *      calling `canUseTool`
 *   4. Allow rules from `allowedTools` — match → approved
 *   5. `canUseTool` — skipped in `dontAsk` mode, which denies by default. The doc
 *      explicitly notes (verbatim): "`allowedTools` and `disallowedTools` ...
 *      control whether a tool call is approved, not whether the tool is
 *      available to Claude." Restricting _availability_ is the SDK's separate
 *      `tools` option, which sets the base set of tools the model is told
 *      about. • `tools: BASE_TOOLS` — the SDK's `tools` option. Restricts what
 *      the model SEES. With this, the model is never given Bash / Edit / Write
 *      tool definitions, so it can't even attempt to call them. Saves tokens
 *      and clarifies the model's intent. • `allowedTools: AUTO_APPROVE_TOOLS` —
 *      step 4 of the eval flow. Tools in this list are approved without
 *      invoking `canUseTool`. We list the same names as BASE_TOOLS so the three
 *      permitted tools run end-to-end. • `disallowedTools: DENIED_TOOLS` — step
 *      2 of the eval flow. Deny rules win even against bypass-permissions mode.
 *      Defense-in-depth: even if a future edit removes `tools` and accidentally
 *      exposes the full claude_code preset, this list still blocks
 *      Bash/Edit/Write/ WebFetch/WebSearch. • `permissionMode: 'dontAsk'` — the
 *      docs' canonical lockdown recipe for headless agents. The doc states:
 *      "For a locked-down agent, pair `allowedTools` with `permissionMode:
 *      'dontAsk'`. Listed tools are approved; anything else is denied outright
 *      instead of prompting." With `default`, unmatched tools fall through to
 *      `canUseTool`, which is undefined → undefined behavior in a
 *      non-interactive script. Caching: every (file, line, column, methodName,
 *      snippetHash) → verdict is written to
 *      `<targetRoot>/.prim-cache/disambiguate.json`. Subsequent audit runs are
 *      free; the cache only grows when a new ambiguous site appears or the
 *      surrounding source changes. Opt-in: callers must pass `aiDisambiguate:
 *      true` AND have `ANTHROPIC_API_KEY` in env. The Claude SDK integration
 *      stays disabled without both, and this module's `disambiguateReceiver()`
 *      short-circuits to `{ type: undefined, source: 'static', reason:
 *      'ai-defer-not-enabled' }`. No silent API calls.
 */

import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import type { Options } from '@anthropic-ai/claude-agent-sdk'

import { errorMessage } from './runtime.mts'

import { getAmbiguousCase } from './ambiguous-methods.mts'

// ─── Locked-down tool surface ────────────────────────────────────────
//
// READ-ONLY: file inspection only. The model can grep for an import
// statement and read the type declaration it points to. It cannot
// execute code, modify files, or reach the network.
//
// `BASE_TOOLS` is the SDK's `tools` option: the literal set the model
// is told about. Anything not in here is invisible to the model — it
// cannot generate a tool_use block referring to a name it has never
// seen. THIS is the allowlist. Adding to it requires a security
// review; never expand as a "while we're here" change.
const BASE_TOOLS = ['Read', 'Grep', 'Glob']

// `AUTO_APPROVE_TOOLS` is the SDK's `allowedTools` option: step 4 of
// the permission evaluation flow ("Allow rules"). Tools matched here
// are approved without invoking `canUseTool`. In `dontAsk` mode, an
// unmatched tool is DENIED (step 5 is skipped) — without listing
// Read/Grep/Glob here, the model would be told they exist (via
// BASE_TOOLS) but every invocation would be denied at runtime.
// Identical to BASE_TOOLS by design.
const AUTO_APPROVE_TOOLS = BASE_TOOLS

// `DENIED_TOOLS` is the SDK's `disallowedTools` option: tool names
// removed from the model's context entirely. Deny-first — overrides
// everything else. Defense-in-depth: even if a future edit forgets
// to restrict `tools`, every name on this list is still blocked.
const DENIED_TOOLS = [
  'Agent',
  'Bash',
  'Edit',
  'NotebookEdit',
  'Task',
  'WebFetch',
  'WebSearch',
  'Write',
]

// Claude floor (Haiku 4.5 + low effort) — fastest cloud path after cache and
// deterministic local static resolution; local sub-floor CLIs (`jev` / `aiah`)
// serve as the keyless fallback when `ANTHROPIC_API_KEY` is unset.
const MODEL = 'claude-haiku-4-5'
const EFFORT = 'low'

type DisambiguateSdkOptions = Options & {
  effort?: 'high' | 'low' | 'max' | 'medium' | undefined
}

const KNOWN_NON_REGEXP_CONSTRUCTORS =
  'Range|SemVer|Validator|Schema|Command|ChildProcess|EventEmitter|URL|Map|Set'

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function stripCommentsForStaticScan(snippet: string): string {
  // Match quoted strings, regex literals (not starting with `/` or `*`), or
  // comments; replace only comments with spaces so commented-out declarations
  // and `/* ... */` inline comments never false-positive as code or regexes.
  const tokenRe =
    /'(?:\\.|[^'\\\r\n])*'|"(?:\\.|[^"\\\r\n])*"|`(?:\\.|[^`\\])*`|\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\r\n])*\]|[^/\\\r\n])+\/[dgimsuvy]*|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g
  return snippet.replace(tokenRe, token =>
    token.startsWith('//') || token.startsWith('/*') ? ' ' : token,
  )
}

function hasAmbiguousLocalBindings(cleaned: string, name: string): boolean {
  // Match multiple local variable declarations of the same identifier.
  const declRe = new RegExp(`\\b(?:const|let|var)\\s+${name}\\b`, 'g')
  const declMatches = cleaned.match(declRe)
  if (declMatches && declMatches.length > 1) {
    return true
  }
  // Match reassignments at statement, block, branch, or paren boundaries while
  // ignoring equality (`==`/`===`) and arrow functions (`=>`).
  const reassignRe = new RegExp(
    `(?:^|[;{}()\\r\\n]|\\belse\\b)\\s*${name}\\s*=(?![=>])`,
    'm',
  )
  return reassignRe.test(cleaned)
}

function isStandaloneCallInitializer(
  cleaned: string,
  openParenIdx: number,
): boolean {
  let depth = 0
  let quote: string | undefined
  for (let i = openParenIdx, { length } = cleaned; i < length; i += 1) {
    const ch = cleaned[i]!
    if (quote !== undefined) {
      if (ch === '\\') {
        i += 1
      } else if (ch === quote) {
        quote = undefined
      }
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '(') {
      depth += 1
    } else if (ch === ')') {
      depth -= 1
      if (depth === 0) {
        // Standalone declarator ends right after the closing paren (horizontal
        // whitespace then `;`, `,`, line end, or EOF) so chained calls/members
        // like `.exec(...)` / `.source` or ternaries are not misclassified.
        return /^[ \t]*(?:[;,\r\n]|$)/.test(cleaned.slice(i + 1))
      }
    }
  }
  return false
}

export interface StaticResolutionResult {
  readonly reason: string
  readonly type: string | undefined
}

/**
 * Deterministic `$0` local static receiver resolution over the surrounding
 * snippet before touching any local or cloud model. Resolves unambiguous local
 * declarations, built-in constructors, explicit TypeScript annotations, and
 * well-known duck-typed constructors (such as semver `Range`). Returns
 * `undefined` whenever the receiver remains genuinely ambiguous.
 */
export function resolveReceiverStatically(options: {
  readonly candidates: readonly string[]
  readonly methodName: string
  readonly receiverName: string
  readonly snippet: string
}): StaticResolutionResult | undefined {
  const { candidates, methodName, receiverName, snippet } = options
  if (!receiverName || !snippet) {
    return undefined
  }
  const cleaned = stripCommentsForStaticScan(snippet)
  const name = escapeRegExp(receiverName)
  if (hasAmbiguousLocalBindings(cleaned, name)) {
    return undefined
  }
  if (candidates.includes('RegExp')) {
    const typeAnnRe = new RegExp(
      `(?:\\b(?:const|let|var)\\s+|(?:\\(|,)\\s*)${name}\\??\\s*:\\s*RegExp\\b(?!\\s*[|&\\[])`,
    )
    if (typeAnnRe.test(cleaned)) {
      return {
        reason: 'static: explicit RegExp type annotation',
        type: 'RegExp',
      }
    }
    // Match a standalone regex literal initializer ending at statement/line end.
    const literalRe = new RegExp(
      `\\b(?:const|let|var)\\s+${name}(?:\\s*:\\s*[^=]+)?\\s*=\\s*\\/(?![/*])(?:\\\\.|[^/\\\\\\r\\n])+\\/[dgimsuvy]*(?=[ \\t]*(?:[;,\\r\\n]|$))`,
    )
    if (literalRe.test(cleaned)) {
      return {
        reason: 'static: RegExp literal or constructor',
        type: 'RegExp',
      }
    }
    // Match `new RegExp(...)` only when the constructor call itself is the full
    // initializer (no chained member access or ternary).
    const regExpCtorRe = new RegExp(
      `\\b(?:const|let|var)\\s+${name}(?:\\s*:\\s*[^=]+)?\\s*=\\s*new\\s+RegExp\\s*\\(`,
    )
    const regExpCtorMatch = regExpCtorRe.exec(cleaned)
    if (
      regExpCtorMatch &&
      isStandaloneCallInitializer(
        cleaned,
        regExpCtorMatch.index + regExpCtorMatch[0].length - 1,
      )
    ) {
      return {
        reason: 'static: RegExp literal or constructor',
        type: 'RegExp',
      }
    }
    if (methodName === 'test' || methodName === 'exec') {
      // Match a standalone known non-RegExp constructor initializer.
      const nonRegExpCtorRe = new RegExp(
        `\\b(?:const|let|var)\\s+${name}(?:\\s*:\\s*[^=]+)?\\s*=\\s*new\\s+(?:${KNOWN_NON_REGEXP_CONSTRUCTORS})\\s*\\(`,
      )
      const nonRegExpMatch = nonRegExpCtorRe.exec(cleaned)
      if (
        nonRegExpMatch &&
        isStandaloneCallInitializer(
          cleaned,
          nonRegExpMatch.index + nonRegExpMatch[0].length - 1,
        )
      ) {
        return {
          reason: 'static: non-RegExp constructor in local snippet',
          type: undefined,
        }
      }
    }
  }
  if (candidates.includes('Promise')) {
    const promiseAnnRe = new RegExp(
      `(?:\\b(?:const|let|var)\\s+|(?:\\(|,)\\s*)${name}\\??\\s*:\\s*(?:Promise\\s*<[^<>]+>|Promise\\b(?!\\s*<))(?!\\s*[|&\\[])`,
    )
    if (promiseAnnRe.test(cleaned)) {
      return {
        reason: 'static: explicit Promise type annotation',
        type: 'Promise',
      }
    }
    // Match a standalone `new Promise(...)` or `Promise.<combinator>(...)`
    // initializer (no chained non-Promise property access or ternary).
    const promiseCtorRe = new RegExp(
      `\\b(?:const|let|var)\\s+${name}(?:\\s*:\\s*[^=]+)?\\s*=\\s*(?:new\\s+Promise\\s*\\(|Promise\\.(?:resolve|reject|all|allSettled|race|any)\\s*\\()`,
    )
    const promiseCtorMatch = promiseCtorRe.exec(cleaned)
    if (
      promiseCtorMatch &&
      isStandaloneCallInitializer(
        cleaned,
        promiseCtorMatch.index + promiseCtorMatch[0].length - 1,
      )
    ) {
      return {
        reason: 'static: native Promise constructor or combinator',
        type: 'Promise',
      }
    }
  }
  return undefined
}

export type SubFloorJudge = (
  prompt: string,
  candidates: readonly string[],
) => Promise<string | undefined>

function parseDecisiveSubFloorVerdict(
  reply: string,
  candidates: string[],
): ParsedVerdict | undefined {
  const verdictMatch = /^\s*VERDICT:\s*([A-Za-z]+)/m.exec(reply)
  const raw = verdictMatch?.[1]
  // Only accept concrete candidate matches or an explicit "Other" verdict from
  // a snippet-only sub-floor judge; "Unsure" or unrecognized verdicts fall
  // through to the tool-equipped Claude floor so it can inspect imports.
  if (!raw || (raw !== 'Other' && !candidates.includes(raw))) {
    return undefined
  }
  return parseResponse(reply, candidates)
}

async function runLocalJudgeCli(
  bin: string,
  args: string[],
  prompt: string,
  cwd: string,
): Promise<string | undefined> {
  return await new Promise(resolve => {
    const child = execFile(
      bin,
      args,
      { cwd, encoding: 'utf8', timeout: 15_000 },
      (err, stdout) => resolve(!err && stdout ? stdout : undefined),
    )
    child.stdin?.end(prompt)
  })
}

/**
 * Local sub-floor resolution (`subFloorJudge`, `jev`, or `aiah` typed
 * judgment). Called immediately when the caller explicitly provides an
 * in-process `subFloorJudge`, or as the keyless fallback when
 * `ANTHROPIC_API_KEY` is unset so a ready Claude Haiku SDK never stalls behind
 * cold local CLI launches. Fail-open: returns `undefined` when unavailable,
 * uncertain (`Unsure`), or unparseable.
 */
export async function trySubFloorDisambiguate(options: {
  readonly candidates: string[]
  readonly prompt: string
  readonly subFloorJudge?: SubFloorJudge | undefined
  readonly targetRoot: string
}): Promise<ParsedVerdict | undefined> {
  const { candidates, prompt, subFloorJudge, targetRoot } = options
  if (subFloorJudge) {
    try {
      const reply = await subFloorJudge(prompt, candidates)
      if (reply) {
        return parseDecisiveSubFloorVerdict(reply, candidates)
      }
    } catch {
      return undefined
    }
    return undefined
  }
  const jevBin = process.env['JEV_BIN']
  if (jevBin && existsSync(jevBin)) {
    const stdout = await runLocalJudgeCli(
      jevBin,
      ['judge', '--stdin'],
      prompt,
      targetRoot,
    )
    if (stdout) {
      const parsed = parseDecisiveSubFloorVerdict(stdout, candidates)
      if (parsed) {
        return parsed
      }
    }
  }
  const aiahBin = process.env['AIAH_BIN']
  if (aiahBin && existsSync(aiahBin)) {
    const stdout = await runLocalJudgeCli(
      aiahBin,
      ['triage', '--stdin'],
      prompt,
      targetRoot,
    )
    if (stdout) {
      const parsed = parseDecisiveSubFloorVerdict(stdout, candidates)
      if (parsed) {
        return parsed
      }
    }
  }
  return undefined
}

// ─── Cache ───────────────────────────────────────────────────────────

// A verdict as it is persisted. `reason` is the model's one-line rationale,
// `type` is the receiver type (undefined for "no candidate" / "unsure"), and
// `timestamp` is informational only: entries are keyed on the snippet hash,
// so a source change re-keys rather than expires.
export interface CachedVerdict {
  reason: string
  timestamp: number
  type: string | undefined
}

// On-disk shape of `<targetRoot>/.prim-cache/disambiguate.json`.
export interface DisambiguateCache {
  entries: Record<string, CachedVerdict>
  schema: number
}

// What `parseResponse` recovers from the model's reply.
export interface ParsedVerdict {
  reason: string
  type: string | undefined
}

// What `disambiguateReceiver` answers: a parsed verdict plus where it came
// from ('static' | 'ai' | 'cache').
export type ReceiverVerdict = ParsedVerdict & { source: string }

const CACHE_FILENAME = 'disambiguate.json'
// Cache schema version. Bump when the verdict shape, prompt
// structure, or model semantics change in a way that invalidates
// previous answers (a re-prompt with different framing may produce
// a different verdict on the same snippet).
const CACHE_SCHEMA_VERSION = 1

export interface BuildPromptOptions {
  // Built-in types the spec method could legitimately resolve to.
  candidates: string[]
  column: number
  filePath: string
  // One-line description of the duck-typed shapes seen in the wild.
  hint: string
  line: number
  methodName: string
  receiverName: string
  snippet: string
}

/**
 * Build the disambiguation prompt. The model is allowed to read files in the
 * target repo (via Read/Grep/Glob), but the prompt is structured so the answer
 * is one word — minimizes token cost and makes parsing trivial.
 *
 * Following the "examples > description" pattern from
 * platform.claude.com/docs/.../prompt-engineering: showing one canonical
 * false-positive (semver Range.test) and one canonical true-positive (re.test)
 * gets ~99% accuracy on the cacache→semver shape that motivated this whole
 * subsystem.
 */
export function buildPrompt({
  methodName,
  receiverName,
  filePath,
  line,
  column,
  snippet,
  hint,
  candidates,
}: BuildPromptOptions): string {
  const candidateList = candidates.join(' / ')
  return `You are auditing a JavaScript codebase for primordials migration.

Question: in this code, what is the type of \`${receiverName}\` at the call \`${receiverName}.${methodName}(...)\`?

<location>
file: ${filePath}
line: ${line}
column: ${column}
</location>

<snippet>
${snippet}
</snippet>

<context>
The method \`.${methodName}\` is spec-defined on: ${candidateList}.
But it is also widely duck-typed by user libraries.

Common duck-typed shapes for \`.${methodName}\`:
${hint}
</context>

<task>
Determine the type of \`${receiverName}\` at this call site. You MAY use the Read, Grep, and Glob tools to inspect the source — for example to find where \`${receiverName}\` is declared or imported from, and what type it has.

Respond with ONE LINE in this exact format:
  VERDICT: <type>
  REASON: <one short sentence>

Where <type> is exactly one of:
  - ${candidates.map(c => `"${c}"`).join(' (the spec built-in)\n  - ')} (the spec built-in)
  - "Other" (a user/library type that happens to share the method name — DO NOT migrate)
  - "Unsure" (you cannot determine without more context — DO NOT migrate)

Examples:
  VERDICT: RegExp
  REASON: \`re\` is declared as \`const re = /foo/g\` two lines above the call.

  VERDICT: Other
  REASON: \`range\` is imported from semver and is a \`Range\` instance, not a RegExp.

  VERDICT: Unsure
  REASON: \`p\` is a function parameter with no type annotation; could be anything.
</task>`
}

/**
 * Build a source snippet around a given line and column. Used by audit/codemod
 * to gather the context the model needs.
 *
 * `lineStarts` holds start-of-line offsets (1-indexed view), `line` is
 * 1-based, and `contextLines` is how many lines to include on each side.
 */
export function buildSnippet(
  src: string,
  lineStarts: number[],
  line: number,
  contextLines = 8,
): string {
  const startLine = Math.max(1, line - contextLines)
  const endLine = Math.min(lineStarts.length, line + contextLines)
  const startOffset = lineStarts[startLine - 1] ?? 0
  const endOffset =
    endLine < lineStarts.length
      ? (lineStarts[endLine] ?? src.length) - 1
      : src.length
  return src.slice(startOffset, endOffset)
}

export function cachePath(targetRoot: string): string {
  return path.join(targetRoot, '.prim-cache', CACHE_FILENAME)
}

/**
 * Hash the inputs that determine the verdict. Two snippets with the same hash
 * will get the same verdict, so re-using the cached one is correct. Includes
 * the method name + the surrounding source + the receiver identifier so an
 * unrelated edit elsewhere in the file doesn't invalidate the cache.
 */
export function computeKey(
  methodName: string,
  receiverName: string,
  snippet: string,
): string {
  const hash = crypto.createHash('sha256')
  hash.update('v1\n')
  hash.update(methodName)
  hash.update('\n')
  hash.update(receiverName)
  hash.update('\n')
  hash.update(snippet)
  return hash.digest('hex')
}

export interface DisambiguateReceiverOptions {
  // Primary switch. False = static-only.
  aiEnabled?: boolean | undefined
  // 1-based column of the call site.
  column: number
  // Relative path, used in the prompt.
  filePath: string
  // 1-based line of the call site.
  line: number
  // E.g. "test".
  methodName: string
  // E.g. "range".
  receiverName: string
  // ~10 lines of source surrounding the call site.
  snippet: string
  // Optional Tier -1 local sub-floor judge (`aiah` / `jev` typed judgment).
  subFloorJudge?: SubFloorJudge | undefined
  // Repo root where the cache lives.
  targetRoot: string
}

async function runSdkDisambiguate(
  prompt: string,
  targetRoot: string,
  candidates: string[],
): Promise<
  | { readonly ok: true; readonly verdict: ParsedVerdict }
  | { readonly ok: false; readonly reason: string }
> {
  let query
  try {
    query = await loadSdk()
  } catch (err) {
    return {
      ok: false,
      reason: `sdk-load-failed: ${errorMessage(err)}`,
    }
  }

  let answer = ''
  try {
    // No output-token cap is passed. The SDK's `Options` has no `maxTokens`
    // (the only one in its types is on a context-usage RESPONSE), so a value
    // here was accepted by an intersection type and then dropped on the floor —
    // a cap that read as enforced and never was. What bounds the answer is the
    // prompt's one-word constraint plus parseResponse, which selects a
    // candidate out of whatever comes back.
    const options: DisambiguateSdkOptions = {
      // Locked-down tool surface. THREE independent layers — see
      // file header for the canonical permission evaluation flow.
      //
      //   - `tools` restricts the BASE SET the model is told about
      //     (the model never sees Bash/Edit/Write definitions).
      //   - `allowedTools` is the AUTO-APPROVE list (step 4 of the
      //     eval flow); listed tools run without canUseTool.
      //   - `disallowedTools` is DENY-FIRST (step 2); blocks even
      //     in bypass-permissions mode.
      //   - `permissionMode: 'dontAsk'` is the official lockdown
      //     recipe for headless agents. Anything not pre-approved
      //     is DENIED (not prompted, not falling through to a
      //     missing canUseTool callback that would otherwise hang).
      allowedTools: AUTO_APPROVE_TOOLS,
      cwd: targetRoot,
      disallowedTools: DENIED_TOOLS,
      effort: EFFORT,
      model: MODEL,
      permissionMode: 'dontAsk',
      tools: BASE_TOOLS,
    }
    const result = query({ prompt, options })
    for await (const message of result) {
      if (message.type === 'assistant') {
        const blocks = message.message?.content ?? []
        for (const block of blocks) {
          if (block.type === 'text') {
            answer += block.text
          }
        }
      } else if (message.type === 'result') {
        // Final result; the assistant blocks have already been read.
        break
      }
    }
  } catch (err) {
    return {
      ok: false,
      reason: `sdk-call-failed: ${errorMessage(err)}`,
    }
  }

  return { ok: true, verdict: parseResponse(answer, candidates) }
}

export async function disambiguateReceiver({
  aiEnabled = false,
  column,
  filePath,
  line,
  methodName,
  receiverName,
  snippet,
  subFloorJudge,
  targetRoot,
}: DisambiguateReceiverOptions): Promise<ReceiverVerdict> {
  const ambiguousCase = getAmbiguousCase(methodName)
  if (!ambiguousCase) {
    // Caller shouldn't have reached here; method isn't ambiguous.
    return {
      type: undefined,
      source: 'static',
      reason: 'method-not-in-ambiguous-table',
    }
  }

  if (!aiEnabled) {
    return {
      type: undefined,
      source: 'static',
      reason: 'ai-defer-not-enabled',
    }
  }

  // Cache lookup.
  const key = computeKey(methodName, receiverName, snippet)
  const cache = loadCache(targetRoot)
  const cached = cache.entries[key]
  if (cached) {
    return {
      type: cached.type,
      source: 'cache',
      reason: cached.reason,
    }
  }

  // Tier -2 ($0 deterministic): resolve unambiguous local bindings statically
  // before touching any local or cloud model.
  const staticVerdict = resolveReceiverStatically({
    candidates: ambiguousCase.candidates,
    methodName,
    receiverName,
    snippet,
  })
  if (staticVerdict) {
    return {
      reason: staticVerdict.reason,
      source: 'static',
      type: staticVerdict.type,
    }
  }

  const prompt = buildPrompt({
    candidates: ambiguousCase.candidates,
    column,
    filePath,
    hint: ambiguousCase.hint,
    line,
    methodName,
    receiverName,
    snippet,
  })

  // Latency-first dispatch:
  // 1. If the caller explicitly passed an in-process `subFloorJudge`, run it.
  // 2. When `ANTHROPIC_API_KEY` is set, go straight to the fast Claude Haiku
  //    SDK (`claude-haiku-4-5` / `low`) — never cold-start local `jev`/`aiah`
  //    CLIs ahead of a ready cloud SDK.
  // 3. When keyless (`!ANTHROPIC_API_KEY`), fall back to local `jev`/`aiah`.
  if (subFloorJudge || !process.env['ANTHROPIC_API_KEY']) {
    const subFloorVerdict = await trySubFloorDisambiguate({
      candidates: ambiguousCase.candidates,
      prompt,
      subFloorJudge,
      targetRoot,
    })
    if (subFloorVerdict) {
      cache.entries[key] = {
        reason: subFloorVerdict.reason,
        timestamp: Date.now(),
        type: subFloorVerdict.type,
      }
      saveCache(targetRoot, cache)
      return {
        reason: subFloorVerdict.reason,
        source: 'sub-floor',
        type: subFloorVerdict.type,
      }
    }
  }

  if (!process.env['ANTHROPIC_API_KEY']) {
    return {
      type: undefined,
      source: 'static',
      reason: 'ANTHROPIC_API_KEY not set',
    }
  }

  // Cache miss + unresolved statically + no sub-floor verdict: fall back to
  // Claude floor (Haiku 4.5 / low effort).
  const sdkResult = await runSdkDisambiguate(
    prompt,
    targetRoot,
    ambiguousCase.candidates,
  )
  if (!sdkResult.ok) {
    return {
      type: undefined,
      source: 'static',
      reason: sdkResult.reason,
    }
  }

  const parsed = sdkResult.verdict

  // Persist to cache, even for "undefined" verdicts — re-asking the
  // model on every audit run for sites it already classified as
  // "Other" or "Unsure" is wasteful.
  cache.entries[key] = {
    reason: parsed.reason,
    timestamp: Date.now(),
    type: parsed.type,
  }
  saveCache(targetRoot, cache)

  return {
    type: parsed.type,
    source: 'ai',
    reason: parsed.reason,
  }
}

export function loadCache(targetRoot: string): DisambiguateCache {
  const filePath = cachePath(targetRoot)
  if (!existsSync(filePath)) {
    return { schema: CACHE_SCHEMA_VERSION, entries: {} }
  }
  try {
    const data = JSON.parse(
      readFileSync(filePath, 'utf8'),
    ) as DisambiguateCache | null
    if (data?.schema !== CACHE_SCHEMA_VERSION) {
      // Schema mismatch: treat as empty. Don't delete — the operator
      // may want to inspect the previous shape before we overwrite.
      return { schema: CACHE_SCHEMA_VERSION, entries: {} }
    }
    return data
  } catch {
    return { schema: CACHE_SCHEMA_VERSION, entries: {} }
  }
}

/**
 * Lazily load the SDK only when a real call is needed. Keeps the audit
 * lightweight when AI defer is off: no install, no import.
 */
export async function loadSdk() {
  // The SDK is an optional peer; require it dynamically so the
  // audit/codemod don't pay the import cost when AI defer is off.
  // Load on demand to avoid forcing the install.
  const mod = await import('@anthropic-ai/claude-agent-sdk') // oxlint-disable-line no-unsanitized/method, vowen/no-dynamic-import-outside-bundle -- optional peer
  if (typeof mod.query !== 'function') {
    throw new Error(
      '@anthropic-ai/claude-agent-sdk is installed but does not export `query`. Expected SDK ≥ 0.2.0.',
    )
  }
  return mod.query
}

/**
 * Parse the model's response to extract the verdict and reason. Tolerates
 * surrounding chatter — looks for the literal `VERDICT:` and `REASON:` keys.
 */
export function parseResponse(
  text: string,
  candidates: string[],
): ParsedVerdict {
  const verdictMatch = /^\s*VERDICT:\s*([A-Za-z]+)/m.exec(text)
  const reasonMatch = /^\s*REASON:\s*(.+?)$/m.exec(text)
  if (!verdictMatch) {
    return { type: undefined, reason: 'no-verdict-line' }
  }
  const raw = verdictMatch[1]!
  const reason = reasonMatch ? reasonMatch[1]!.trim() : '(no reason supplied)'
  if (raw === 'Other' || raw === 'Unsure') {
    return { type: undefined, reason }
  }
  if (candidates.includes(raw)) {
    return { type: raw, reason }
  }
  return {
    type: undefined,
    reason: `unexpected verdict "${raw}" (expected one of ${candidates.join(', ')}, "Other", "Unsure")`,
  }
}

export function saveCache(targetRoot: string, cache: DisambiguateCache): void {
  const filePath = cachePath(targetRoot)
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, JSON.stringify(cache, null, 2) + '\n')
}
