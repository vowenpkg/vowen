#!/usr/bin/env node
import { getScriptLogger } from '../process/script-output.mts'
import { sharedGithubWorkflowsPath } from '../paths/util.mts'
/*
 * @file Check that pack readers use anonymous GHCR without stale Release App
 *   fallback inputs.
 *
 *   Exit: 0 when vowen workflow steps do not wire private payload credentials;
 *   1 when an obsolete input remains.
 *   Usage: node .vowen/scripts/check/vowen-pack-workflow-payloads-are-fetchable.mts [--quiet]
 */

import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from './debug.mts'
import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  parseDocument,
} from 'yaml'

import { REPO_ROOT } from '../paths.mts'
import { isVowenPackProducer } from '../member/vowen-membership.mts'
import { isVowenPackConsumer } from '../../../packages/ai/catalog/hooks/vowen/_shared/vowen/roster.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { YAMLMap } from 'yaml'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export const PAYLOAD_TOKEN_INPUT = 'payload-token-client-id'
export const PAYLOAD_KEY_INPUT = 'payload-token-private-key'
export const PAYLOAD_FETCHING_COMPOSITES: readonly string[] = [
  './.github/actions/vowen/checkout',
  './.github/actions/vowen/setup-and-install',
]

/**
 * One workflow step that still carries an obsolete private payload token.
 */
export interface UnwiredStep {
  readonly composite: string
  readonly line: number
  readonly workflow: string
}

/**
 * The steps in one workflow that invoke a payload-fetching composite with a
 * removed private payload-token input. Pure — text in, findings out.
 *
 * A step's extent is found by scanning forward from its `uses:` line to the
 * next line that starts a sibling list item or dedents out of the step. That
 * span is what gets searched, so a token input belonging to a LATER step never
 * counts as this one's.
 */
export function findUnwiredSteps(
  text: string,
  workflow: string,
): UnwiredStep[] {
  const lineCounter = new LineCounter()
  const document = parseDocument(text, { lineCounter })
  if (document.errors.length > 0 || document.warnings.length > 0) {
    return [{ composite: 'invalid workflow YAML', line: 1, workflow }]
  }
  function nodeLine(node: unknown): number {
    const range = (node as { range?: readonly number[] | undefined } | null)
      ?.range
    return lineCounter.linePos(range?.[0] ?? 0).line
  }
  function resolveNode(node: unknown): unknown {
    const seen = new Set<unknown>()
    let resolved = node
    while (isAlias(resolved)) {
      if (seen.has(resolved)) {
        return undefined
      }
      seen.add(resolved)
      try {
        resolved = resolved.resolve(document)
      } catch {
        return undefined
      }
    }
    return resolved
  }
  const anchors = new Map<string, number>()
  let aliasProblemLine: number | undefined
  function inspectAliases(node: unknown): void {
    if (aliasProblemLine !== undefined || node === null || node === undefined) {
      return
    }
    const anchor = (node as { anchor?: unknown | undefined }).anchor
    if (typeof anchor === 'string') {
      if (anchors.has(anchor)) {
        aliasProblemLine = nodeLine(node)
        return
      }
      anchors.set(anchor, nodeLine(node))
    }
    if (isAlias(node)) {
      if (resolveNode(node) === undefined) {
        aliasProblemLine = nodeLine(node)
      }
      return
    }
    if (isMap(node)) {
      for (const pair of node.items) {
        if (
          isAlias(pair.key) ||
          (isScalar(pair.key) && pair.key.value === '<<')
        ) {
          aliasProblemLine = nodeLine(pair.key)
          return
        }
        inspectAliases(pair.key)
        inspectAliases(pair.value)
      }
    } else if (isSeq(node)) {
      for (const item of node.items) {
        inspectAliases(item)
      }
    }
  }
  inspectAliases(document.contents)
  if (aliasProblemLine !== undefined) {
    return [
      {
        composite: 'malformed or ambiguous YAML alias',
        line: aliasProblemLine,
        workflow,
      },
    ]
  }
  const out: UnwiredStep[] = []
  const visited = new Set<unknown>()
  function payloadStepFinding(node: YAMLMap): UnwiredStep | undefined {
    const rawUses = node.get('uses', true)
    if (rawUses === undefined) {
      return undefined
    }
    const usesNode = resolveNode(rawUses)
    if (!isScalar(usesNode) || typeof usesNode.value !== 'string') {
      return {
        composite: 'invalid workflow uses value',
        line: nodeLine(node),
        workflow,
      }
    }
    if (!PAYLOAD_FETCHING_COMPOSITES.includes(usesNode.value)) {
      return undefined
    }
    const withNode = resolveNode(node.get('with', true))
    return isMap(withNode) &&
      (withNode.get(PAYLOAD_TOKEN_INPUT, true) !== undefined ||
        withNode.get(PAYLOAD_KEY_INPUT, true) !== undefined)
      ? { composite: usesNode.value, line: nodeLine(node), workflow }
      : undefined
  }
  function visitNode(value: unknown): void {
    const node = resolveNode(value)
    if (node === undefined || visited.has(node)) {
      return
    }
    visited.add(node)
    if (isMap(node)) {
      const finding = payloadStepFinding(node)
      if (finding) {
        out.push(finding)
      }
      for (const pair of node.items) {
        visitNode(pair.value)
      }
    } else if (isSeq(node)) {
      for (const item of node.items) {
        visitNode(item)
      }
    }
  }
  visitNode(document.contents)
  return out
}

function listWorkflows(repoRoot: string): string[] {
  const dir = sharedGithubWorkflowsPath(repoRoot)
  try {
    if (
      lstatSync(dir).isSymbolicLink() ||
      lstatSync(path.dirname(dir)).isSymbolicLink()
    ) {
      return []
    }
    return readdirSync(dir, { withFileTypes: true })
      .filter(entry => entry.isFile() && /\.ya?ml$/u.test(entry.name))
      .map(entry => path.join(dir, entry.name))
      .toSorted()
  } catch {
    return []
  }
}

export function main(): number {
  const quiet = process.argv.includes('--quiet')
  if (!isVowenPackConsumer(REPO_ROOT)) {
    // Only the producer legitimately has no pin: it builds the pack instead of
    // fetching it. Every member is thin and pins the bundle it hydrates from, so
    // a member with no pin never fetches and its workflows silently run without
    // the payload — the failure this check exists to name.
    if (isVowenPackProducer(REPO_ROOT)) {
      if (!quiet) {
        debugNs(
          'vowen:check',
          '[vowen-pack-workflow-payloads-are-fetchable] the vowen-pack producer builds the payload rather than fetching it — the input is inert here.',
        )
      }
      return 0
    }
    logger.fail(
      '[vowen-pack-workflow-payloads-are-fetchable] this checkout is not a recognized vowen-pack consumer or producer.',
    )
    logger.error(
      [
        'What:   the checkout identity does not resolve through the vowen roster.',
        'Where:  the checkout origin and vowen roster.',
        'Wanted: every vowen checkout resolves as one producer or one consumer.',
        'Fix:    correct the origin remote or roster entry.',
      ].join('\n'),
    )
    return 1
  }
  const workflows = listWorkflows(REPO_ROOT)
  const unwired: UnwiredStep[] = []
  for (let i = 0, { length } = workflows; i < length; i += 1) {
    const file = workflows[i]!
    let text
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    unwired.push(...findUnwiredSteps(text, path.basename(file)))
  }
  if (unwired.length) {
    logger.fail(
      '[vowen-pack-workflow-payloads-are-fetchable] workflow step(s) still pass obsolete private payload-token inputs:',
    )
    logger.error(
      `  What:   ${unwired.length} vowen install/checkout step(s) still pass credentials for the removed private GitHub Release fallback.`,
    )
    logger.error('  Where:  the workflow + line below.')
    logger.error('  Saw:    wanted every step wired, saw unwired:')
    for (let i = 0, { length } = unwired; i < length; i += 1) {
      const step = unwired[i]!
      logger.error(`    x ${step.workflow}:${step.line}  ${step.composite}`)
    }
    logger.error(
      '  Fix:    remove the payload-token inputs; public GHCR pull needs no Release App token.',
    )
    return 1
  }
  if (!quiet) {
    debugNs(
      'vowen:check',
      `[vowen-pack-workflow-payloads-are-fetchable] all vowen install/checkout steps across ${workflows.length} workflow(s) use anonymous GHCR pulls.`,
    )
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'thin member: vowen install/checkout workflow steps use anonymous GHCR pulls',
  help: `Usage: node .vowen/scripts/check/vowen-pack-workflow-payloads-are-fetchable.mts`,
  json: 'result',
}

/* c8 ignore start - entry-point wiring, exercised by running the script. */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
