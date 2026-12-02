#!/usr/bin/env node
/*
 * @file `check --all` gate: an MCP server exposes its REAL tools, never a
 *   `discover`/`execute` facade.
 *
 *   The pressure to collapse is real and the damage is invisible. A server with
 *   fifty tools costs tokens in every client's context, so folding them behind
 *   two generic entry points looks like a saving. It is not: the client's own
 *   tool search and code mode already work across every connected server, and
 *   the models are trained on them. A per-server dispatcher re-implements that
 *   layer where the client cannot see it, in a shape no model was trained on,
 *   and the model then has to navigate both. Atlassian's Rovo MCP v2 shipped
 *   exactly this, replacing ~50 named tools with `discover` + `execute`.
 *
 *   Two defects:
 *
 *   1. A FACADE NAME - `discover`, `execute`, `invoke`, `run`, `call`,
 *      `dispatch`, `use_tool`. A server naming one of these is almost never
 *      naming a capability; it is hiding the rest behind a dispatcher.
 *
 *   2. TOO FEW TOOLS - a server below MIN_TOOLS has either collapsed or never
 *      exposed its surface. A server with a genuinely small surface names
 *      itself in the exemption list and says so.
 *
 *   The lint rule `vowen/mcp-tool-names-are-conventional` covers the same
 *   naming ground at the AST level for source this repo lints. This check is
 *   the repo-wide twin: it reads the tool names a server actually declares, so
 *   it also covers a server whose tools come from a table the linter reaches
 *   through a call it cannot follow.
 *
 *   ESCAPE HATCH. `FACADE_EXEMPTIONS` maps a server path to a written reason.
 *   A reason is required because it is what a later reader uses to decide
 *   whether the exemption still applies; an entry with no reason is a silent
 *   opt-out that outlives whoever added it.
 *
 *   Runs per-tree. Exit: 0 - clean or no MCP server; 1 - a facade.
 *
 *   Usage: node .vowen/scripts/check/mcp-servers-expose-named-tools.mts [--quiet]
 */

import { getScriptLogger } from '../process/script-output.mts'
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { normalizePath } from './shared/paths.mts'

import { walkSimple } from '../../../packages/ai/catalog/hooks/vowen/shared/ast/core.mts'
import type { AcornNode } from '../../../packages/ai/catalog/hooks/vowen/shared/ast/core.mts'
import { REPO_ROOT } from '../paths.mts'
import { GENERATED_GLOBS } from '../constants/generated-globs.mts'
import { collectTrackedFiles } from '../fs/tracked-globs.mts'
import { TEST_FILE_GLOBS } from '../test-support/collection.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * Names a facade collapses to. A tool called `execute` takes the capability out
 * of the name and puts it in an argument, where no client's tool search can
 * index it.
 */
export const FACADE_NAMES: ReadonlySet<string> = new Set([
  'call',
  'discover',
  'dispatch',
  'execute',
  'invoke',
  'run',
  'use_tool',
])

/**
 * Below this, a server has either collapsed its surface or never exposed one.
 * Three is deliberately low: the gate targets a collapse, not a small server.
 */
export const MIN_TOOLS = 3

export function minimumServerTools(file: string): number {
  const local = normalizePath(file).replace(/^template\/base\/universal\//, '')
  // Fallow exposes exactly the two configured analysis modes; neither dispatches other tools.
  return local === '.vowen/scripts/mcp/fallow/run.mts' ? 2 : MIN_TOOLS
}

/**
 * Servers allowed to break the rule, each with the reason a later reader needs
 * to judge whether it still applies. A reason is mandatory - a bare path is a
 * silent opt-out that outlives whoever added it.
 */
export const FACADE_EXEMPTIONS: Readonly<Record<string, string>> = {}

/**
 * Whether `source` looks like an MCP server rather than a client or a test.
 *
 * Requires the `tools/list` handler specifically. A file merely importing an
 * MCP type, or asserting on a tool name, is not a server.
 */
export function isMcpServerSource(source: string): boolean {
  if (usesSharedMcpHandler(source)) {
    return true
  }
  if (
    (!source.includes('setRequestHandler') ||
      !source.includes('tools/list') ||
      !source.includes('tools/call')) &&
    !source.includes('\\u') &&
    !source.includes('\\x')
  ) {
    return false
  }
  // Parsed, never imported and never text-scanned. Importing is out: a server
  // module starts a stdio read loop the moment it loads, so inspecting every
  // candidate that way would launch each one. Parsing executes nothing, and it
  // knows a real `setRequestHandler('tools/list', ...)` call from the same
  // string sitting in a comment, a doc block, or a test fixture.
  const methods = new Set<string>()
  walkSimple(source, {
    CallExpression(node: AcornNode) {
      const call = node as unknown as {
        arguments?:
          | Array<{ type?: string | undefined; value?: unknown | undefined }>
          | undefined
        callee?:
          | {
              name?: string | undefined
              property?: { name?: string | undefined } | undefined
            }
          | undefined
      }
      if (call.callee?.property?.name !== 'setRequestHandler') {
        return
      }
      const first = call.arguments?.[0]
      if (first?.type === 'Literal' && typeof first.value === 'string') {
        methods.add(first.value)
      }
    },
  })
  return methods.has('tools/list') && methods.has('tools/call')
}

export function usesSharedMcpHandler(source: string): boolean {
  if (!source.includes('createMcpRequestHandler') && !source.includes('\\u')) {
    return false
  }
  let detected = false
  walkSimple(source, {
    CallExpression(node: AcornNode) {
      const call = node as unknown as {
        callee?: { name?: string | undefined } | undefined
      }
      if (call.callee?.name === 'createMcpRequestHandler') {
        detected = true
      }
    },
  })
  return detected
}

export function sharedCatalogImport(source: string): string | undefined {
  if (!source.includes('createMcpRequestHandler') && !source.includes('\\u')) {
    return undefined
  }
  let catalogName: string | undefined
  const imports = new Map<string, string>()
  walkSimple(source, {
    CallExpression(node: AcornNode) {
      const call = node as unknown as {
        arguments?: Array<{ name?: string | undefined }> | undefined
        callee?: { name?: string | undefined } | undefined
      }
      if (call.callee?.name === 'createMcpRequestHandler') {
        catalogName = call.arguments?.[1]?.name
      }
    },
    ImportDeclaration(node: AcornNode) {
      const declaration = node as unknown as {
        source?: { value?: unknown | undefined } | undefined
        specifiers?:
          | Array<{ local?: { name?: string | undefined } | undefined }>
          | undefined
      }
      const specifier = declaration.source?.value
      if (typeof specifier !== 'string' || !specifier.startsWith('.')) {
        return
      }
      for (const imported of declaration.specifiers ?? []) {
        const localName = imported.local?.name
        if (localName) {
          imports.set(localName, specifier)
        }
      }
    },
  })
  return catalogName ? imports.get(catalogName) : undefined
}

/**
 * Every tool name a server source declares.
 *
 * Reads the `name:` of each object that also carries an `inputSchema`, which is
 * the MCP tool-definition shape. An object with only a `name` is something
 * else - a server identity block, a package descriptor - and is skipped.
 */
interface ObjectProperty {
  key?: { name?: string | undefined; value?: unknown | undefined } | undefined
  value?: { type?: string | undefined; value?: unknown | undefined } | undefined
}

/**
 * The tool name an object literal's `properties` declare, or undefined when the
 * object is not an MCP tool definition.
 *
 * Both keys must sit in the SAME object. The earlier text scan paired them
 * through a 400-character window, which could marry a `name` to an
 * `inputSchema` belonging to a different object entirely.
 */
export function readToolDefinitionName(
  properties: readonly unknown[],
): string | undefined {
  let toolName: string | undefined
  let hasSchema = false
  for (let i = 0, { length } = properties; i < length; i += 1) {
    const property = properties[i] as ObjectProperty | undefined
    const key = property?.key?.name ?? property?.key?.value
    if (key === 'inputSchema') {
      hasSchema = true
    } else if (key === 'name') {
      const literal = property?.value
      if (literal?.type === 'Literal' && typeof literal.value === 'string') {
        toolName = literal.value
      }
    }
  }
  return hasSchema ? toolName : undefined
}

export function declaredToolNames(source: string): string[] {
  if (!source.includes('inputSchema') && !source.includes('\\u')) {
    return []
  }
  const names: string[] = []
  walkSimple(source, {
    ObjectExpression(node: AcornNode) {
      const properties =
        (node as unknown as { properties?: unknown[] | undefined })
          .properties ?? []
      const toolName = readToolDefinitionName(properties)
      if (toolName !== undefined) {
        names.push(toolName)
      }
    },
  })
  return names
}

export function importedToolNames(file: string, source: string): string[] {
  const specifier = sharedCatalogImport(source)
  if (!specifier) {
    return []
  }
  try {
    return declaredToolNames(
      readFileSync(path.resolve(path.dirname(file), specifier), 'utf8'),
    )
  } catch {
    return []
  }
}

export function serverToolNames(file: string, source: string): string[] {
  return usesSharedMcpHandler(source)
    ? importedToolNames(file, source)
    : declaredToolNames(source)
}

export interface FacadeFinding {
  readonly file: string
  readonly reason: string
}

/**
 * Pure verdict: why `names` is a facade, or undefined when it is not.
 *
 * Order matters. A facade name is reported ahead of a low count, because a
 * two-tool `discover`/`execute` server trips both and the naming is the
 * actionable half.
 */
export function facadeVerdict(
  names: readonly string[],
  config: {
    readonly facadeNames: ReadonlySet<string>
    readonly minTools: number
  },
): string | undefined {
  const { facadeNames, minTools } = config
  for (let i = 0, { length } = names; i < length; i += 1) {
    if (facadeNames.has(names[i]!)) {
      return `exposes the facade tool '${names[i]!}'`
    }
  }
  if (names.length > 0 && names.length < minTools) {
    return `exposes ${names.length} tool(s), under the ${minTools} floor`
  }
  return undefined
}

/**
 * Every candidate server file under `dir`.
 */
export async function collectServerFiles(dir: string): Promise<string[]> {
  const files = await collectTrackedFiles(['**/*.{cjs,mjs,mts,ts}'], {
    absolute: true,
    cwd: dir,
    dot: true,
    ignore: [
      ...GENERATED_GLOBS,
      ...TEST_FILE_GLOBS,
      '**/{test,tests,__tests__,coverage,dist}/**',
    ],
  })
  return files
    .filter(file => {
      try {
        return statSync(file).size <= 2_000_000
      } catch {
        return false
      }
    })
    .toSorted()
}

async function main(): Promise<void> {
  const files = await collectServerFiles(REPO_ROOT)
  const findings: FacadeFinding[] = []
  for (let i = 0, { length } = files; i < length; i += 1) {
    const file = files[i]!
    let source: string
    try {
      source = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    if (!isMcpServerSource(source)) {
      continue
    }
    const rel = normalizePath(path.relative(REPO_ROOT, file))
    if (FACADE_EXEMPTIONS[rel] !== undefined) {
      continue
    }
    const names = serverToolNames(file, source)
    if (names.length === 0 && usesSharedMcpHandler(source)) {
      findings.push({
        file: rel,
        reason: 'does not resolve an explicit local tool catalog',
      })
      continue
    }
    const reason = facadeVerdict(names, {
      facadeNames: FACADE_NAMES,
      minTools: minimumServerTools(rel),
    })
    if (reason !== undefined) {
      findings.push({ file: rel, reason })
    }
  }
  if (findings.length === 0) {
    if (!process.argv.includes('--quiet')) {
      logger.log(
        'mcp-servers-expose-named-tools: every MCP server exposes its real tools.',
      )
    }
    process.exitCode = 0
    return
  }
  logger.fail(
    `mcp-servers-expose-named-tools: ${findings.length} server(s) hide their surface:`,
  )
  logger.group()
  for (let i = 0, { length } = findings; i < length; i += 1) {
    logger.fail(`${findings[i]!.file}: ${findings[i]!.reason}`)
  }
  logger.groupEnd()
  logger.fail(
    'What:  a server folds its tools behind a generic dispatcher, so no client can index them.',
  )
  logger.fail(
    'Saw:   tool search moved INTO the server, where the model was never trained on it.',
  )
  logger.fail(
    'Fix:   expose the real tools and let the client compose them. A server that must differ adds itself to FACADE_EXEMPTIONS with a reason.',
  )
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe: 'verifies every MCP server exposes named tools, not a facade',
  help: `Usage: node .vowen/scripts/check/mcp-servers-expose-named-tools.mts [flags]

  --quiet  suppress the success message`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
