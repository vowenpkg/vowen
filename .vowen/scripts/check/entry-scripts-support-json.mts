/**
 * @file Checks that CLI entry scripts declare shared result or native JSON
 *   capability.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  discoverEntryScripts,
  isEntryScriptSource,
} from '../entry-scripts/discovery.mts'
import type { EntryScript } from '../entry-scripts/discovery.mts'
import { debugNs } from './debug.mts'
import { tryParse } from '../../../packages/ai/catalog/hooks/vowen/shared/ast/core.mts'
import type { AcornNode } from '../../../packages/ai/catalog/hooks/vowen/shared/ast/core.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { getScriptLogger } from '../process/script-output.mts'
import {
  isEntryGuardCondition,
  runMainCallExpr,
  runMainCallOf,
  shortCircuitGuardAction,
} from '../entry-scripts/syntax.mts'
import type { EstreeNode } from '../entry-scripts/syntax.mts'

export type EntryJsonDefect = 'missing-runner' | 'missing-json-capability'

export interface EntryJsonFinding {
  file: string
  kind: EntryJsonDefect
}

function isNode(value: unknown): value is AcornNode {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof Reflect.get(value, 'type') === 'string' &&
    typeof Reflect.get(value, 'start') === 'number' &&
    typeof Reflect.get(value, 'end') === 'number'
  )
}

function nodes(value: unknown): AcornNode[] {
  return Array.isArray(value) ? value.filter(isNode) : []
}

function unwrapNode(value: unknown): AcornNode | undefined {
  let node = isNode(value) ? value : undefined
  while (
    node &&
    [
      'TSAsExpression',
      'TSSatisfiesExpression',
      'ParenthesizedExpression',
    ].includes(node.type)
  ) {
    node = isNode(node['expression']) ? node['expression'] : undefined
  }
  return node
}

function metadataPropertiesHaveJson(
  properties: readonly AcornNode[],
  text: string,
): boolean {
  let valid = false
  const sourceBytes = Buffer.from(text)
  for (const property of properties) {
    if (
      property.type === 'SpreadElement' ||
      sourceBytes.at(property.start) === 91 /* '[' */
    ) {
      return false
    }
    const key = property['key']
    if (!isNode(key) || (key['name'] !== 'json' && key['value'] !== 'json')) {
      continue
    }
    const capability = unwrapNode(property['value'])
    if (
      valid ||
      property['computed'] ||
      property['kind'] !== 'init' ||
      !isNode(capability)
    ) {
      return false
    }
    valid =
      capability.type === 'Literal' &&
      ['result', 'native'].includes(String(capability['value']))
    if (!valid) {
      return false
    }
  }
  return valid
}

function metadataHasJson(
  body: readonly AcornNode[],
  text: string,
  options: { file?: string | undefined; seen?: Set<string> | undefined } = {},
): boolean {
  for (const statement of body) {
    const declaration = isNode(statement['declaration'])
      ? statement['declaration']
      : statement
    if (
      declaration.type !== 'VariableDeclaration' ||
      declaration['kind'] !== 'const'
    ) {
      continue
    }
    for (const binding of nodes(declaration['declarations'])) {
      const id = binding['id']
      if (!isNode(id) || id['name'] !== 'SCRIPT_META') {
        continue
      }
      const value = unwrapNode(binding['init'])
      if (value?.type !== 'ObjectExpression') {
        return false
      }
      return metadataPropertiesHaveJson(nodes(value['properties']), text)
    }
  }
  return importedMetadataHasJson(body, options)
}

function importedMetadataHasJson(
  body: readonly AcornNode[],
  config: { file?: string | undefined; seen?: Set<string> | undefined },
): boolean {
  const opts = { __proto__: null, ...config } as typeof config
  if (!opts.file) {
    return false
  }
  const seen = opts.seen ?? new Set<string>()
  const file = path.resolve(opts.file)
  if (seen.has(file) || seen.size >= 64) {
    return false
  }
  seen.add(file)
  for (const statement of body) {
    if (
      statement.type !== 'ImportDeclaration' ||
      statement['importKind'] === 'type'
    ) {
      continue
    }
    const source = statement['source']
    if (
      !isNode(source) ||
      typeof source['value'] !== 'string' ||
      !source['value'].startsWith('.')
    ) {
      continue
    }
    const importsMetadata = nodes(statement['specifiers']).some(binding => {
      const imported = binding['imported']
      const local = binding['local']
      return (
        binding.type === 'ImportSpecifier' &&
        binding['importKind'] !== 'type' &&
        isNode(imported) &&
        imported['name'] === 'SCRIPT_META' &&
        isNode(local) &&
        local['name'] === 'SCRIPT_META'
      )
    })
    if (!importsMetadata) {
      continue
    }
    const importedFile = path.resolve(path.dirname(file), source['value'])
    try {
      const importedText = readFileSync(importedFile, 'utf8')
      const program = tryParse(importedText)
      const importedBody = program ? nodes(program['body']) : []
      return (
        exportsMetadata(importedBody) &&
        metadataHasJson(importedBody, importedText, {
          file: importedFile,
          seen,
        })
      )
    } catch {
      return false
    }
  }
  return false
}

function exportsMetadata(body: readonly AcornNode[]): boolean {
  return body.some(statement => {
    if (
      statement.type !== 'ExportNamedDeclaration' ||
      statement['exportKind'] === 'type' ||
      statement['source']
    ) {
      return false
    }
    const declaration = statement['declaration']
    if (isNode(declaration) && declaration.type === 'VariableDeclaration') {
      return nodes(declaration['declarations']).some(binding => {
        const id = binding['id']
        return isNode(id) && id['name'] === 'SCRIPT_META'
      })
    }
    return nodes(statement['specifiers']).some(binding => {
      const local = binding['local']
      const exported = binding['exported']
      return (
        isNode(local) &&
        local['name'] === 'SCRIPT_META' &&
        isNode(exported) &&
        exported['name'] === 'SCRIPT_META'
      )
    })
  })
}

function importedRunners(body: readonly AcornNode[]): Set<string> {
  const names = new Set<string>()
  for (const statement of body) {
    if (statement.type !== 'ImportDeclaration') {
      continue
    }
    const source = statement['source']
    if (
      !isNode(source) ||
      typeof source['value'] !== 'string' ||
      !(
        source['value'].endsWith('process/main/run.mts') ||
        source['value'].endsWith('process/bootstrap/run.mts')
      )
    ) {
      continue
    }
    for (const binding of nodes(statement['specifiers'])) {
      const imported = binding['imported']
      const local = binding['local']
      if (
        isNode(imported) &&
        isNode(local) &&
        (imported['name'] === 'runMain' ||
          imported['name'] === 'runMainAsync' ||
          imported['name'] === 'runMainMinimal' ||
          imported['name'] === 'runMainMinimalAsync') &&
        local['name'] === imported['name']
      ) {
        names.add(String(local['name']))
      }
    }
  }
  return names
}

function entryCalls(body: readonly AcornNode[]): EstreeNode[] {
  const calls: EstreeNode[] = []
  for (const statement of body) {
    const test = statement['test']
    if (
      statement.type === 'IfStatement' &&
      isNode(test) &&
      isEntryGuardCondition(test)
    ) {
      const consequent = statement['consequent']
      if (!isNode(consequent)) {
        continue
      }
      const actions =
        consequent.type === 'BlockStatement'
          ? nodes(consequent['body'])
          : [consequent]
      for (const action of actions) {
        const call = runMainCallOf(action)
        if (call) {
          calls.push(call)
        }
      }
    } else if (statement.type === 'ExpressionStatement') {
      const expression = statement['expression']
      if (!isNode(expression)) {
        continue
      }
      const action = shortCircuitGuardAction(expression)
      const call = action ? runMainCallExpr(action) : runMainCallOf(statement)
      if (call) {
        calls.push(call)
      }
    }
  }
  return calls
}

export function classifyEntryJson(
  text: string,
  options: { entry?: boolean | undefined; file?: string | undefined } = {},
): EntryJsonDefect | undefined {
  const program = tryParse(text)
  if (!program) {
    return options.entry || text.startsWith('#!') ? 'missing-runner' : undefined
  }
  const body = nodes(program['body'])
  const calls = entryCalls(body)
  if (!isEntryScriptSource(text, { explicit: options.entry })) {
    return undefined
  }
  const imported = importedRunners(body)
  if (
    !calls.length ||
    calls.some(call => !imported.has(call.callee?.name ?? ''))
  ) {
    return 'missing-runner'
  }
  if (
    !metadataHasJson(body, text, { file: options.file }) ||
    calls.some(
      call =>
        call.arguments?.[1]?.type !== 'Identifier' ||
        call.arguments[1].name !== 'SCRIPT_META',
    )
  ) {
    return 'missing-json-capability'
  }
  return undefined
}

export function scanEntryJson(
  options: {
    entries?: readonly EntryScript[] | undefined
    repoRoot?: string | undefined
  } = {},
): EntryJsonFinding[] {
  const repoRoot = options.repoRoot ?? REPO_ROOT
  const findings: EntryJsonFinding[] = []
  for (const entry of options.entries ?? discoverEntryScripts({ repoRoot })) {
    const kind =
      entry.text === undefined || !entry.parseable
        ? 'missing-runner'
        : classifyEntryJson(entry.text, {
            entry: true,
            file: path.join(repoRoot, entry.file),
          })
    if (kind) {
      findings.push({ file: entry.file, kind })
    }
  }
  return findings
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks CLI entries declare shared result or native JSON capability',
  help: 'Usage: node .vowen/scripts/check/entry-scripts-support-json.mts [--json]\nSelf-description is checked by entry-scripts-are-self-describing.mts.',
  json: 'result',
}

export function main(
  options: { entries?: readonly EntryScript[] | undefined } = {},
): number {
  const findings = scanEntryJson(options)
  if (!findings.length) {
    debugNs('vowen:check', 'CLI entries declare JSON capability')
    return 0
  }
  const logger = getScriptLogger()
  for (const finding of findings) {
    logger.error(
      `${finding.file}: ${finding.kind}. Use shared runMain(() => main(), SCRIPT_META) with json: 'result' or 'native'.`,
    )
  }
  return 1
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
