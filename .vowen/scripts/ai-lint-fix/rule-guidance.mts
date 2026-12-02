/*
 * @file Rule allowlist + per-rule prompt guidance for the AI-fix orchestrator.
 *   Kept separate from `cli.mts` because:
 *
 *   1. The data is large (~200 LOC of prompt text) and changes independently from
 *      the orchestrator logic.
 *   2. Editing a prompt is a content review, not a code review — having it in its
 *      own file makes that distinction visible.
 *   3. Adding / removing a rule is a one-file edit here; the orchestrator just
 *      imports `AI_HANDLED_RULES` + `RULE_GUIDANCE` and works with whatever's
 *      defined. Invariant: every entry in `AI_HANDLED_RULES` must have a
 *      matching key in `RULE_GUIDANCE`. The orchestrator iterates findings,
 *      filters to AI-handled rules, then looks up the guidance text per rule
 *      id. A missing guidance entry would render an empty `<rule>` block — the
 *      lint runner's `validate-template.mts` could enforce this if drift ever
 *      becomes a concern.
 */

import { AI_TIER } from './runtime.mts'

import type { AiEffort } from './runtime.mts'

// Rules below need an AI-driven fix because the right rewrite
// depends on surrounding code structure that a regex / AST pass can't
// safely infer. Each one IS fixable — the AI step does the work.
// The deterministic linter already handled the unambiguous shapes;
// what remains is the structural-rewrite set.
// Fully deterministic rules (`vowen/prefer-node-builtin-imports` and
// `vowen/no-namespace-import`) are handled by Oxlint autofix / ast-grep and
// are deliberately absent here.
export const AI_HANDLED_RULES: ReadonlySet<string> = new Set([
  'vowen/inclusive-language',
  'vowen/max-file-lines',
  'vowen/no-fetch-prefer-http-request',
  'vowen/no-malformed-bypass-marker',
  'vowen/no-parenthetical-aside',
  'vowen/no-placeholders',
  'vowen/no-source-sniffing',
  'vowen/personal-path-placeholders',
  'vowen/prefer-async-spawn',
  'vowen/prefer-exists-sync',
  'vowen/prefer-non-capturing-group',
  'vowen/prefer-vowen-lib-normalize-path',
  'vowen/prefer-undefined-over-null',
  'vowen/require-regex-comment',
])

/**
 * Explicit registry of `AI_HANDLED_RULES` entries whose Oxlint rule carries
 * `fixable: 'code'` for unambiguous shapes while retaining a genuine
 * non-deterministic residue that requires judgment. Enforced by
 * `check/ai-handled-rules-are-not-autofixable.mts`: any `fixable` rule in
 * `AI_HANDLED_RULES` without a justified residue entry fails the gate.
 */
export const PARTIAL_AUTOFIX_RESIDUE: Readonly<Record<string, string>> = {
  __proto__: null,
  'vowen/inclusive-language':
    'Fixed map terms autofix deterministically; master/slave/evil require domain context.',
  'vowen/no-malformed-bypass-marker':
    'Trailing marker placement and markers with an immediately preceding explanation comment autofix deterministically; truly reasonless markers require reading intent.',
  'vowen/personal-path-placeholders':
    'Placeholder drift (<me> -> <user>) autofixes deterministically; literal usernames require source vs build-config diagnosis.',
  'vowen/prefer-async-spawn':
    'Pure spawn/spawnSync import-source swaps autofix deterministically; mixed node:child_process imports, namespace calls, and sync-to-async caller-chain rewrites require judgment.',
  'vowen/prefer-exists-sync':
    'Custom wrappers and idiomatic try/catch or .then/.catch fs.access checks autofix deterministically; non-idiomatic access/stat control flow stays AI-handled.',
  'vowen/prefer-non-capturing-group':
    'Inline .test() regex literals autofix deterministically; stored or exported regexes may have cross-file capture consumers and need semantic inspection.',
  'vowen/prefer-undefined-over-null':
    'Unexported local-scope bindings without sentinel comments autofix deterministically; exported contracts, property writes, typed annotations, and sentinel-commented bindings stay AI-handled.',
  'vowen/prefer-vowen-lib-normalize-path':
    'Global .replace(/[\\\\/]/g, "/") and .replaceAll("\\\\", "/") calls autofix to normalizePath(...) with import injection; single-hit .replace(/\\\\/, "/") and dual-separator .test()/.exec() matches stay AI-handled.',
  'vowen/require-regex-comment':
    'Standard complex regexes (<= 120 chars) autofix deterministically from the regjsparser AST; oversized patterns stay AI-handled for semantic prose.',
} as unknown as Readonly<Record<string, string>>

/**
 * Capability tier per rule. The orchestrator picks the highest-tier model among
 * a per-file batch's rules so a single Haiku-only file goes cheap, a mixed
 * batch gets Sonnet, and any `max-file-lines` finding triggers Opus (module
 * splits are real refactoring).
 *
 * Why per-rule rather than per-file or per-finding:
 *
 * - Per-finding would spawn N AI calls per file. Wasteful.
 * - Per-file flat would route everything to Sonnet defensively. Wasteful too.
 * - Per-rule + escalation matches the actual cost surface: simple regex-shaped
 *   rewrites (identifier rename, null→undefined, fs.X → X) work fine on Haiku;
 *   control-flow + caller-chain rewrites (fetch→httpJson, sync→async, fs.access
 *   → existsSync) need Sonnet; module decomposition needs Opus.
 *
 * Tier order: `claude-haiku-4-5` < `claude-sonnet-4-6` < `claude-opus-4-8`. Add
 * new rules to the right bucket when adding to AI_HANDLED_RULES.
 */
export const RULE_MODEL_TIER: Readonly<
  Record<string, 'haiku' | 'opus' | 'sonnet'>
> = {
  __proto__: null,
  'vowen/inclusive-language': 'haiku',
  // Module decomposition. The model has to read the whole file, partition
  // by domain, decide what each new module exports, and rewrite imports
  // in every consumer. Real refactoring; Opus's depth pays back.
  'vowen/max-file-lines': 'opus',
  // Control-flow / caller-chain rewrite: the fetch → httpJson error-handling
  // shape needs surrounding code read and side effects reasoned about.
  'vowen/no-fetch-prefer-http-request': 'sonnet',
  'vowen/no-malformed-bypass-marker': 'haiku',
  // Parenthetical aside: the right rewrite depends on where the prose lives.
  // Drop the aside from a description or tagline, flesh it into a full sentence
  // in a code comment, or promote it to a Note: sentence. Prose judgment, not a
  // mechanical swap, so Sonnet's depth over Haiku's comma-flatten failure mode.
  'vowen/no-parenthetical-aside': 'sonnet',
  'vowen/no-placeholders': 'haiku',
  // Source-sniffing: rewrite a text-scan into a typed-export read or AST parse
  // or justify-disable when the scan is genuinely necessary — reads + reasons
  // about surrounding code, not a mechanical substitution.
  'vowen/no-source-sniffing': 'sonnet',
  'vowen/personal-path-placeholders': 'haiku',
  // Caller-chain rewrite: the sync→async conversion changes every caller.
  'vowen/prefer-async-spawn': 'sonnet',
  // Remaining non-idiomatic fs.access/fs.stat existence checks after the
  // deterministic autofixer clears wrappers and common try/catch/.then idioms.
  'vowen/prefer-exists-sync': 'haiku',
  // Non-`.test()` regex capture groups after inline `.test()` autofix.
  'vowen/prefer-non-capturing-group': 'haiku',
  // Mechanical path-separator rewrite to `normalizePath(p)` import.
  'vowen/prefer-vowen-lib-normalize-path': 'haiku',
  'vowen/prefer-undefined-over-null': 'haiku',
  // Short part-by-part regex breakdown comment directly above the pattern.
  'vowen/require-regex-comment': 'haiku',
} as unknown as Readonly<Record<string, 'haiku' | 'opus' | 'sonnet'>>

/**
 * Map a tier label to the canonical Claude Code model ID — derived from
 * Vowen's AI_TIER ladder, so a global tier bump lands in one place.
 */
export const TIER_MODEL: Readonly<Record<'haiku' | 'opus' | 'sonnet', string>> =
  {
    __proto__: null,
    haiku: AI_TIER.haiku.model,
    opus: AI_TIER.opus.model,
    sonnet: AI_TIER.sonnet.model,
  } as Readonly<Record<'haiku' | 'opus' | 'sonnet', string>>

/**
 * Map a tier label to its reasoning-effort level (claude `--effort`). Effort
 * rides alongside the model per the CLAUDE.md token-spend rule ("match model
 * AND effort to the job") — a cheap model on max effort still burns reasoning
 * tokens a mechanical rewrite never needs. The tier ladder already encodes the
 * job's complexity, so effort tracks it: regex-shaped Haiku rewrites run `low`;
 * caller-chain Sonnet rewrites run `medium`; Opus module splits (the one tier
 * that genuinely reasons over the whole file) run `high`. The lib's
 * `spawnAiAgent` passes this through as the claude `--effort` flag; other
 * agents ignore it. Resolved via `AiEffort` from
 * `runtime.mts`.
 */
export const TIER_EFFORT: Readonly<
  Record<'haiku' | 'opus' | 'sonnet', AiEffort>
> = {
  __proto__: null,
  haiku: AI_TIER.haiku.effort,
  opus: AI_TIER.opus.effort,
  sonnet: AI_TIER.sonnet.effort,
} as unknown as Readonly<Record<'haiku' | 'opus' | 'sonnet', AiEffort>>

/**
 * Pick the highest tier present in a per-file batch's rule set. Returns a tier
 * label; the caller resolves it to a model via `TIER_MODEL`. Default (no
 * recognized rules in batch) is `haiku` — the floor tier.
 *
 * `ruleIds` is a concrete array (not `Iterable<string>`) so the loop can use
 * the cached-length for-loop idiom the vowen's `prefer-cached-for-loop` lint
 * rule enforces. Callers in cli.mts already build a string[] via
 * `findings.map(f => f.ruleId).filter(...)`.
 */
export function escalateTier(
  ruleIds: readonly string[],
): 'haiku' | 'opus' | 'sonnet' {
  let highest: 'haiku' | 'opus' | 'sonnet' = 'haiku'
  let sawAny = false
  for (let i = 0, { length } = ruleIds; i < length; i += 1) {
    const tier = RULE_MODEL_TIER[ruleIds[i]!]
    if (!tier) {
      continue
    }
    sawAny = true
    if (tier === 'opus') {
      return 'opus'
    }
    if (tier === 'sonnet') {
      highest = 'sonnet'
    }
  }
  // No recognized rules → fall back to haiku floor instead of escalating to sonnet.
  return sawAny ? highest : 'haiku'
}

/**
 * Per-rule guidance — concise, low-freedom, one canonical rewrite per rule.
 * Built per Anthropic's prompt-engineering best practices: direct instructions,
 * XML structure, examples per rule.
 *
 * Each entry is rendered into the prompt as `<rule id="...">…</rule>` inside a
 * `<rules>` block. The agent sees only the rules that fired in the current
 * file, so noise stays low.
 */
export const RULE_GUIDANCE: Readonly<Record<string, string>> = {
  // null-prototype object literal.
  // oxlint-disable-next-line vowen/prefer-undefined-over-null -- proto null
  __proto__: null,
  // Rule guidance string documents the legacy terms it scans for.
  // oxlint-disable-next-line vowen/inclusive-language -- rule guidance string
  'vowen/inclusive-language':
    'Replace `master`/`slave` with the contextually correct term: `main` (branch), `primary`/`controller` (process), `replica`/`worker`/`secondary`/`follower` (subordinate). Read the surrounding code to pick the right one. Do not autofix when an external API field name forces the legacy term — leave a `// inclusive-language: external-api` comment instead.',
  'vowen/max-file-lines':
    'Split the file along its natural boundaries: one tool/domain/phase per file. Name the new files descriptively (`spawn-cdxgen.mts`, `parse-arguments.mts`). Update import paths in callers. Do not introduce a barrel just to hide the split. A file in the soft band (501–1000 lines) MUST split — there is no exemption marker there. The exemption is hard-cap-only (>1000 lines): only when one genuine cohesive unit (a single parser/state-machine/table that truly cannot split, or a generated artifact) exceeds 1000 lines, add a leading max-file-lines comment of the form category-then-reason naming WHAT the file is (never the self-judgment words legitimate/ok/exempt).',
  'vowen/no-fetch-prefer-http-request':
    'Replace `fetch(url, opts)` with the right Vowen HTTP helper: `httpJson` when the caller calls `.json()` on the response, `httpText` when it calls `.text()`, `httpRequest` for raw access. Add the named import.',
  'vowen/no-malformed-bypass-marker':
    'A disable marker (`oxlint-disable-next-line <rule>` or `oxlint-disable-next-line <rule>`) is missing its required `-- <reason>`. Append ` -- <reason>` where the reason states WHY the waiver is correct, read from the disabled line plus any comment directly above it (for example `// oxlint-disable-next-line vowen/prefer-undefined-over-null -- spec returns null here`). Keep the marker AND the code it guards exactly as-is; only add the reason. If multiple rules are listed, justify them all. Never delete the marker or change the guarded line.',
  'vowen/no-parenthetical-aside': `A prose parenthetical aside fired — text shaped like \`word (extra detail) more\`. The detector already skips code-shaped parens such as call args, \`(0o444)\`, and backtick spans, so what fired is genuine prose. Choose the rewrite by WHERE the prose lives. NEVER swap the parens for commas: mechanical comma-flattening is the exact failure this rule exists to stop — it is ungrammatical and cannot tell an aside from a list.

<context-rules>
  1. JSON "description" fields, package taglines, and README one-line headings: the aside is decoration the line does not need. DROP it and keep the sentence tight.
  2. Code comments, \`//\` or block form: FLESH the parenthetical into a full-sentence thought. Fold the detail into a real sentence, or a following sentence, so the comment reads as prose rather than a note with a bracketed afterthought.
  3. A detail that genuinely must stand apart: promote it to a \`Note: …\` sentence instead of a parenthetical.
</context-rules>

<hard-rules>
  - NEVER rewrite \`(X)\` to \`, X,\`. Comma-flattening is banned.
  - Preserve meaning. Only descriptions and taglines may shed a decorative aside; a code comment keeps its information, reshaped into a sentence.
  - Rewrite ONLY the flagged prose span. Do not touch code, data string literals, or a paren the detector did not flag.
</hard-rules>

<bad-fix description="Mechanical comma-flatten. Ungrammatical, cannot tell an aside from a list. NEVER do this.">
- // Resolve the config dir \`~/.gemini\` (all OSes).
+ // Resolve the config dir \`~/.gemini\`, all OSes.
- // Read the config (and, for Claude, memory).
+ // Read the config, and, for Claude, memory,
- // Match glob patterns (forward slashes on Win).
+ // Match glob patterns, forward slashes on Win.
</bad-fix>

<good-fix description="Flesh a code comment into a full sentence; the detail becomes prose.">
- // Resolve the config dir \`~/.gemini\` (all OSes).
+ // Resolve the config dir \`~/.gemini\`, the same path on every OS.
- // Read the config (and, for Claude, memory).
+ // Read the config, plus the memory file when the backend is Claude.
- // Match glob patterns (forward slashes on Win).
+ // Match glob patterns. On Windows the separators are forward slashes.
</good-fix>

<good-fix description="Description or tagline: drop the decorative aside.">
- "description": "Fast bundler (written in Rust)"
+ "description": "Fast bundler"
</good-fix>

<good-fix description="A detail that must stand apart becomes a Note: sentence.">
- // Retry the request (only idempotent verbs are safe to replay).
+ // Retry the request. Note: only idempotent verbs are safe to replay.
</good-fix>`,
  'vowen/no-placeholders':
    'Implement the placeholder. If the work is too large, do NOT delete the marker — leave the file unchanged and explain in your final reply.',
  'vowen/no-source-sniffing':
    'Code that scans source/file TEXT with a regex to infer behavior (for example, regex-testing a file string for a `module.exports =` assignment or an export keyword). Prefer rewriting to import the module and read its typed export (e.g. a `defineHook` instance), or parse the AST, instead of matching raw text. If a behavior-preserving rewrite is not safely possible because the text-scan is genuinely necessary (e.g. it lints raw source that cannot be imported), append `// oxlint-disable-next-line vowen/no-source-sniffing -- <reason>` with a concrete justification. Never silently weaken behavior to satisfy the rule.',
  'vowen/personal-path-placeholders':
    "Two scenarios. (1) Source code / docs / tests: replace literal usernames in user-home paths with the canonical placeholder — `<user>` for /Users/ and /home/, `<USERNAME>` for C:\\Users\\. Env-var forms (`$HOME`, `${USER}`, `%USERNAME%`) are also acceptable. (2) WASM / generated bundles / minified output: a literal username inside compiled output means the bundler is leaking the developer's path. Trace back to the build config (esbuild / rolldown / webpack `sourcemap`, `sourceRoot`, `__dirname` baking, fs.realpath calls in plugins) and fix THAT — do not chase the string in the artifact.",
  'vowen/prefer-async-spawn': `Replace \`node:child_process\` spawn calls with equivalents from \`.vowen/scripts/process/child-process.mts\`. The helper exports BOTH names so a sync caller keeps using \`spawnSync\` and only the import source changes; only convert sync → async when the enclosing function is already async (or can be safely made async) AND every caller of that function is async-ready.

<process>
  1. List every spawn-family callsite in the file: \`spawnSync(\`, \`spawn(\`, \`child_process.spawnSync(\`, \`cp.spawnSync(\`. Note which names are actually used.
  2. For each callsite, decide: (a) keep sync semantics — use \`spawnSync\` from the lib (drop-in, same args, same return shape \`{ status, stdout, stderr }\`); or (b) convert to async — use \`spawn\` from the lib (returns a Promise of \`{ code, stdout, stderr }\`, requires \`await\`, requires async enclosing context, return shape uses \`.code\` not \`.status\`). Default to (a) unless you can verify (b) is safe — sync → async is a contract change.
  3. Update the import line to the Vowen process helper. If every callsite stays sync, import \`spawnSync\`; if every callsite becomes async, import \`spawn\`; if mixed, import both.
  4. Self-verify before stopping: re-read the file. Confirm EVERY \`spawnSync(\` callsite is satisfied by the new import (either the name is in the import list OR you converted that callsite to \`await spawn(\`). A file that imports only \`spawn\` but still contains \`spawnSync(\` is broken — fix it before you declare done.
</process>

<good-fix description="Sync caller; safest path is keeping sync semantics by importing spawnSync from the lib.">
- import { spawnSync } from 'node:child_process'
+ import { spawnSync } from '../process/child-process.mts'

  function run(cmd) {
    const r = spawnSync(cmd, [], { encoding: 'utf8' })
    return r.status === 0
  }
</good-fix>

<bad-fix description="What you must NOT do: rename the import without updating callsites.">
- import { spawnSync } from 'node:child_process'
+ import { spawn } from '../process/child-process.mts'

  function run(cmd) {
    const r = spawnSync(cmd, [], { encoding: 'utf8' })  // ❌ spawnSync is no longer imported — runtime ReferenceError
    return r.status === 0
  }
</bad-fix>

<good-fix description="Async caller; can switch to lib's async spawn AND update return-shape access.">
- import { spawnSync } from 'node:child_process'
+ import { spawn } from '../process/child-process.mts'

  async function run(cmd) {
    const r = await spawn(cmd, [], { stdio: 'pipe' })
    return r.code === 0  // .code, not .status
  }
</good-fix>`,
  'vowen/prefer-exists-sync':
    'Rewrite `fs.access` / `fs.stat` existence-checks to `existsSync(p)` from `node:fs`. Common shapes: `try { await fs.access(p); return true } catch { return false }` → `return existsSync(p)`. `await fs.access(p).then(() => true).catch(() => false)` → `existsSync(p)`. `if (await fs.stat(p))` → `if (existsSync(p))`. When the stat result is destructured for metadata (`s.size`, `s.mtime`, `s.isDirectory()`), KEEP the stat call and add a one-line comment stating intent — that is not an existence check. Trace back through callers: if the caller awaited a Promise<boolean>, the rewrite collapses to a sync boolean and the await becomes a no-op (safe).',
  'vowen/prefer-non-capturing-group':
    'A bare `(...)` capture group fired. If its captured text IS used (referenced by group index or name, or consumed by `String.prototype.split` / `matchAll` / `replace` group references), convert it to a NAMED group `(?<name>...)` with a descriptive name. If the group exists only for precedence or quantification and its capture is never read, convert it to non-capturing `(?:...)`. Read how the regex matches are consumed to decide. Do not change what the pattern matches.',
  'vowen/prefer-vowen-lib-normalize-path':
    'A manual path-separator rewrite fired (replacing backslashes with forward slashes on a path string). Replace the hand-rolled rewrite with `normalizePath(p)` from `.vowen/scripts/paths/normalize.mts`. For code that runs before the scripts are available, use its local dependency-free path conversion helper. Verify the rewrite is semantically identical (normalizePath yields one forward-slash-separated representation across platforms).',
  'vowen/prefer-undefined-over-null':
    'First check whether null and undefined represent distinct states. Preserve a three-state cache such as null = not initialized, undefined = unavailable (do not retry), and a WeakMap = ready. Do not collapse those states, change strict guards, or add an initialization flag merely to satisfy this style rule. For member fields, Map entries, or other cases the rule cannot prove, use a narrow disable comment explaining the sentinel. Also preserve external API contracts. Only when null and undefined are interchangeable, flip BOTH the value and its surrounding type annotation in lockstep: `let x: string | null = null` → `let x: string | undefined = undefined`. Update related strict comparisons only after checking all reads and writes; leave loose equality alone. If a caller or contract outside the target file makes safety uncertain, skip the finding rather than partially rewriting it.',
  'vowen/require-regex-comment': `Add a \`//\` comment that explains the flagged regex for a junior reader who won't mentally execute it. Put it on the line directly ABOVE the regex (preferred) or trailing the same line. Break the pattern into its parts and say what each MATCHES, not just what the variable is for.

<process>
  1. Read the whole regex. Identify its parts: anchors (\`^\`/\`$\`), character classes (\`[\\s,{]\`), groups (\`(?:…)\`), quantifiers (\`*\`/\`+\`/\`?\`/\`{n}\`), alternations (\`a|b\`), escapes (\`\\d\`, \`\\.\`).
  2. Write 1–6 short lines: for each meaningful part, "<the syntax> <what it matches>". Lead with the overall intent in one phrase.
  3. Place the comment ABOVE the regex line at the same indentation. Don't restate the variable name — explain the PATTERN.
  4. Don't change the regex itself. If after reading it you judge it genuinely trivial/obvious, add \`// oxlint-disable-next-line vowen/require-regex-comment\` on its own line above instead of a breakdown.
</process>

<good-fix description="A property-key matcher, broken into boundary / name / terminator.">
+ // Match a \`model\` property KEY: a boundary before the name (whitespace,
+ // comma, opening brace, or start), the literal \`model\`, then \`:\` / \`,\` / \`}\`
+ // after it — so it sees \`model: x\` and the shorthand \`model\` but not \`customModel\`.
  const hasModel = /(?:[\\s,{]|^)model\\s*[:,}]/.test(span)
</good-fix>

<bad-fix description="Restates the variable, explains nothing about the pattern.">
+ // check for model
  const hasModel = /(?:[\\s,{]|^)model\\s*[:,}]/.test(span)
</bad-fix>`,
} as unknown as Readonly<Record<string, string>>
