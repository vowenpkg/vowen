/*
 * @file Code-as-law: every vowen/repo CLI entry script SELF-DESCRIBES — it
 *   answers `--describe` (one-line purpose) and `-h`/`--help` (usage) without
 *   running its side effect. The shared runner owns the interception
 *   (`.vowen/scripts/process/main/run.mts`), so the enforceable shape is the
 *   call site: an entry-guarded script must invoke `runMain(<main>, <meta>)`
 *   with the ScriptMeta second argument, imported from the shared runner
 *   itself. Four defects are flagged, scanning every `.mts` under
 *   .vowen/scripts/ + scripts/repo/:
 *
 *   1. no-run-main — the file carries an entry guard
 *      (`isMainModule(import.meta.url)` / `import.meta.main`, as an
 *      `IfStatement` OR a top-level `<guard> && <call>` short-circuit) whose
 *      body never calls the shared runner, so a help request runs the
 *      script's side effect instead of printing usage. The fix is
 *      `runMain(() => main(), SCRIPT_META)`.
 *   2. no-meta — the guard calls `runMain(...)` with a single argument, so
 *      the runner has nothing to print. The fix is passing a
 *      `ScriptMeta { describe, help }` second argument; TypeScript enforces
 *      the shape once it is passed.
 *   3. runs-on-import — the file invokes its own pipeline from a TOP-LEVEL
 *      statement (`main()`, `void main()`, `await main()`, `export const run
 *      = main().catch(…)`), so merely loading the module starts the work.
 *      Nothing gates on argv, so `--describe` and `--help` never get a turn:
 *      `node .vowen/scripts/update.mts --describe` ran a full taze update plus
 *      `pnpm install`, rewriting four tracked files. Defects 1 and 2 both
 *      assume an entry guard exists to inspect — a file with NO guard at all
 *      read as "a library, out of scope" and passed. The fix is the same
 *      shape as the others: keep the work inside `main`, export it for the
 *      tests, and end the file with `if (isMainModule(import.meta.url)) {
 *      runMain(() => main(), SCRIPT_META) }`.
 *   4. no-json — the guard's `runMain(...)` call SHAPE looks compliant (two
 *      arguments), but `runMain` is SHADOWED: a local `function runMain() {}`
 *      / `const runMain = …` declaration, or an import of `runMain` from
 *      somewhere other than `process/main/run.mts`. The shadow matches
 *      defects 1-3's identifier-only check yet does not answer `--describe
 *      --json` / `--json`, because that support lives in the shared
 *      runner's own code, not in anything the call site can express. The
 *      fix is importing the real one: `import { runMain } from
 *      '../process/main/run.mts'`.
 *
 *   Detection is a real parse, not a regex: the vowen's WASM acorn parses the
 *   `.mts` source directly (`typescript: true`, via the hooks' shared
 *   `ast/core.mts` surface), so a guard pattern quoted in a comment or a
 *   guidance string can never false-positive. Vowen convention keeps the
 *   entry guard, `main`, and exports at module top level, so the scan runs
 *   `walkRecursive` with no-op function/class visitors: those subtrees are
 *   pruned INSIDE wasm and never materialize across the boundary — only
 *   guard `IfStatement`s, top-level `&&`-guarded `ExpressionStatement`s, and
 *   `ImportDeclaration`s cross into JS. This is the standard-things/esm
 *   `parseTopLevel` optimization, expressed as walker pruning.
 *
 *   Run standalone: `node .vowen/scripts/check/entry-scripts-are-self-describing.mts`.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { debugNs } from './debug.mts'

import { parseSync } from 'rolldown/utils'
import {
  guardVerdict,
  isEntryGuardCondition,
  isSharedRunnerName,
  runMainCallExpr,
  runMainCallOf,
  runMainCallVerdict,
  shortCircuitGuardAction,
  topLevelRunsPipeline,
} from '../entry-scripts/syntax.mts'
import type {
  EstreeNode,
  SelfDescribeDefect,
} from '../entry-scripts/syntax.mts'
export type { SelfDescribeDefect } from '../entry-scripts/syntax.mts'
import { discoverEntryScripts } from '../entry-scripts/discovery.mts'
import type { EntryScript } from '../entry-scripts/discovery.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * The self-describe defects, each with its own fix + operator message. See
 * the file header for what each one means.
 */
export interface Finding {
  // repo-root-relative path of the offending entry script.
  file: string
  // Which self-describe defect this is — each has its own fix + message.
  kind: SelfDescribeDefect
}

const SHARED_RUN_MAIN_SUFFIX = 'process/main/run.mts'
const SHARED_BOOTSTRAP_RUN_SUFFIX = 'process/bootstrap/run.mts'
const ENTRY_PARSE_OPTIONS = { preserveParens: false } as const

interface SwitchCaseNode {
  readonly consequent?: readonly EstreeNode[] | undefined
}

interface StatementContainerNode extends EstreeNode {
  readonly block?: EstreeNode | undefined
  readonly cases?: readonly SwitchCaseNode[] | undefined
  readonly finalizer?: EstreeNode | undefined
  readonly handler?: { readonly body?: EstreeNode | undefined } | undefined
}

const SINGLE_BODY_STATEMENT_TYPES = new Set([
  'DoWhileStatement',
  'ForInStatement',
  'ForOfStatement',
  'ForStatement',
  'LabeledStatement',
  'WhileStatement',
  'WithStatement',
])

function pushStatementList(
  statements: readonly EstreeNode[] | undefined,
  pending: EstreeNode[],
): void {
  if (!statements) {
    return
  }
  for (let i = 0, { length } = statements; i < length; i += 1) {
    pending.push(statements[i]!)
  }
}

function pushTryChildren(
  node: StatementContainerNode,
  pending: EstreeNode[],
): void {
  if (node.block) {
    pending.push(node.block)
  }
  if (node.handler?.body) {
    pending.push(node.handler.body)
  }
  if (node.finalizer) {
    pending.push(node.finalizer)
  }
}

function pushSwitchChildren(
  cases: readonly SwitchCaseNode[] | undefined,
  pending: EstreeNode[],
): void {
  if (!cases) {
    return
  }
  for (let i = 0, { length } = cases; i < length; i += 1) {
    pushStatementList(cases[i]?.consequent, pending)
  }
}

function pushStatementContainerChildren(
  node: StatementContainerNode,
  pending: EstreeNode[],
): void {
  if (node.type === 'BlockStatement' || node.type === 'StaticBlock') {
    if (Array.isArray(node.body)) {
      pushStatementList(node.body, pending)
    }
    return
  }
  if (node.type === 'TryStatement') {
    pushTryChildren(node, pending)
    return
  }
  if (node.type === 'SwitchStatement') {
    pushSwitchChildren(node.cases, pending)
    return
  }
  if (
    SINGLE_BODY_STATEMENT_TYPES.has(node.type) &&
    node.body &&
    !Array.isArray(node.body)
  ) {
    pending.push(node.body)
  }
}

function collectGuardVerdicts(
  body: readonly EstreeNode[],
): Array<SelfDescribeDefect | undefined> {
  const verdicts: Array<SelfDescribeDefect | undefined> = []
  const pending: EstreeNode[] = [...body]
  while (pending.length > 0) {
    const node = pending.pop()!
    if (node.type === 'IfStatement') {
      if (node.test !== undefined && isEntryGuardCondition(node.test)) {
        verdicts.push(guardVerdict(node))
      }
      continue
    }
    if (node.type === 'ExpressionStatement') {
      const action =
        node.expression === undefined
          ? undefined
          : shortCircuitGuardAction(node.expression)
      if (action !== undefined) {
        verdicts.push(runMainCallVerdict(runMainCallExpr(action)))
      } else {
        const call = runMainCallOf(node)
        if (call) {
          verdicts.push(runMainCallVerdict(call))
        }
      }
      continue
    }
    pushStatementContainerChildren(node as StatementContainerNode, pending)
  }
  return verdicts
}

function isShadowingImport(node: EstreeNode): boolean {
  const source = node.source?.value
  if (
    typeof source === 'string' &&
    (source.endsWith(SHARED_RUN_MAIN_SUFFIX) ||
      source.endsWith(SHARED_BOOTSTRAP_RUN_SUFFIX))
  ) {
    return false
  }
  for (const spec of node.specifiers ?? []) {
    if (isSharedRunnerName(spec.local?.name)) {
      return true
    }
  }
  return false
}

function isShadowingRunMainNode(node: EstreeNode): boolean {
  if (node.type === 'FunctionDeclaration') {
    return isSharedRunnerName(node.id?.name)
  }
  if (node.type === 'VariableDeclaration') {
    return (node.declarations ?? []).some(decl =>
      isSharedRunnerName(decl.id?.name),
    )
  }
  return node.type === 'ImportDeclaration' && isShadowingImport(node)
}

function hasShadowedRunMainInProgram(program: EstreeNode): boolean {
  const pending: unknown[] = [program]
  while (pending.length > 0) {
    const current = pending.pop()
    if (!current || typeof current !== 'object') {
      continue
    }
    const node = current as EstreeNode
    if (typeof node.type === 'string' && isShadowingRunMainNode(node)) {
      return true
    }
    const values: readonly unknown[] = Object.values(current)
    for (let i = 0, { length } = values; i < length; i += 1) {
      const child = values[i]
      if (Array.isArray(child)) {
        for (let j = 0, { length: childLen } = child; j < childLen; j += 1) {
          const item = child[j]
          if (item && typeof item === 'object') {
            pending.push(item)
          }
        }
      } else if (child && typeof child === 'object') {
        pending.push(child)
      }
    }
  }
  return false
}

/**
 * Classify one script source: `undefined` when compliant or out of scope (a
 * library that neither guards an entry nor runs its own pipeline, or an
 * unparseable file), else the defect kind. Pure — exported for tests.
 */
export function classifyEntrySource(
  text: string,
  options: { entry?: boolean | undefined } = {},
): SelfDescribeDefect | undefined {
  const parsed = parseSync('entry.mts', text, ENTRY_PARSE_OPTIONS)
  if (parsed.errors.length > 0) {
    return options.entry ? 'no-run-main' : undefined
  }
  const program = parsed.program as unknown as EstreeNode
  const body = Array.isArray(program.body) ? program.body : []
  // Running on import outranks the guard verdicts: a module that starts its
  // work at load time never reaches argv, so nothing a guard does downstream
  // can answer --describe.
  if (topLevelRunsPipeline(body)) {
    return 'runs-on-import'
  }
  const verdicts = collectGuardVerdicts(body)
  // A compliant guard settles the file; the worst defect otherwise wins. An
  // unparseable file collects nothing — the lint/type gates own reporting it.
  if (verdicts.length === 0) {
    return options.entry ? 'no-run-main' : undefined
  }
  if (!verdicts.includes(undefined)) {
    return verdicts.includes('no-run-main') ? 'no-run-main' : 'no-meta'
  }
  // At least one guard's call shape is compliant. Confirm the `runMain` it
  // calls is not shadowed by a local declaration or a differently-sourced
  // import — --json support lives entirely in the shared runner's own code,
  // so an identifier-only match is not enough to prove the call answers it.
  return hasShadowedRunMainInProgram(program) ? 'no-json' : undefined
}

export function scan(
  repoRoot: string = REPO_ROOT,
  entries: readonly EntryScript[] = discoverEntryScripts({ repoRoot }),
): Finding[] {
  const findings: Finding[] = []
  for (const entry of entries) {
    const kind =
      entry.text === undefined || !entry.parseable
        ? 'no-run-main'
        : classifyEntrySource(entry.text, { entry: true })
    if (kind) {
      findings.push({ file: entry.file, kind })
    }
  }
  return findings
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks every vowen/repo CLI entry script answers --describe and --help via runMain(() => main(), meta)',
  help: 'Usage: node .vowen/scripts/check/entry-scripts-are-self-describing.mts',
  json: 'result',
}

export function main(
  options: { entries?: readonly EntryScript[] | undefined } = {},
): number {
  const findings = scan(REPO_ROOT, options.entries)
  if (findings.length === 0) {
    debugNs('vowen:check', 'every vowen/repo CLI entry self-describes')
    return 0
  }
  const noRunMain = findings.filter(f => f.kind === 'no-run-main')
  const noMeta = findings.filter(f => f.kind === 'no-meta')
  const onImport = findings.filter(f => f.kind === 'runs-on-import')
  const noJson = findings.filter(f => f.kind === 'no-json')
  if (noRunMain.length > 0) {
    logger.error(
      `entry-scripts-are-self-describing: ${noRunMain.length} entry script(s) never call the shared runner, so --describe/--help run the side effect instead of printing usage.`,
    )
    logger.error(
      '  Wrap the entry: `runMain(() => main(), SCRIPT_META)` from .vowen/scripts/process/main/run.mts.',
    )
    for (let i = 0, { length } = noRunMain; i < length; i += 1) {
      logger.error(`  • ${noRunMain[i]!.file}`)
    }
  }
  if (noMeta.length > 0) {
    logger.error(
      `entry-scripts-are-self-describing: ${noMeta.length} runMain call(s) pass no ScriptMeta, so the runner has nothing to print for --describe/--help.`,
    )
    logger.error(
      '  Pass the second argument: `runMain(() => main(), { describe, help })`.',
    )
    for (let i = 0, { length } = noMeta; i < length; i += 1) {
      logger.error(`  • ${noMeta[i]!.file}`)
    }
  }
  if (onImport.length > 0) {
    logger.error(
      `entry-scripts-are-self-describing: ${onImport.length} entry script(s) start their work at module scope, so --describe/--help never get a turn.`,
    )
    logger.error(
      '  Where: a top-level statement invoking main() — `main()`, `void main()`, `await main()`, or `export const run = main().catch(…)`.',
    )
    logger.error(
      '  Saw: the pipeline running on import; wanted: nothing running until the entry guard does.',
    )
    logger.error(
      '  Fix: export main, delete the module-scope invocation, and end the file with `if (isMainModule(import.meta.url)) { runMain(() => main(), SCRIPT_META) }`.',
    )
    for (let i = 0, { length } = onImport; i < length; i += 1) {
      logger.error(`  • ${onImport[i]!.file}`)
    }
  }
  if (noJson.length > 0) {
    logger.error(
      `entry-scripts-are-self-describing: ${noJson.length} entry script(s) call a runMain that is not the shared runner, so --describe --json / --json are not answered.`,
    )
    logger.error(
      "  Where: a guard's runMain(() => main(), meta) call whose runMain binding is locally declared or imported from somewhere other than the shared runner.",
    )
    logger.error(
      '  Saw: an identifier named runMain with two arguments; wanted: the real one, since --json support lives in its code, not in the call site.',
    )
    logger.error(
      "  Fix: `import { runMain } from '../process/main/run.mts'` (adjust the relative path to your file).",
    )
    for (let i = 0, { length } = noJson; i < length; i += 1) {
      logger.error(`  • ${noJson[i]!.file}`)
    }
  }
  return 1
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
