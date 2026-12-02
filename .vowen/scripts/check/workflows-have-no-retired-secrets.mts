#!/usr/bin/env node
import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { parseDocument } from 'yaml'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import {
  DECLARED_CI_SECRETS,
  DECLARED_CI_VARIABLES,
  RETIRED_SECRETS,
} from './actions-secrets-are-declared.mts'
import type { ScriptMeta } from '../process/main/run.mts'
const logger = getScriptLogger()
const SECRET_FIRST_VARIABLE_NAMES: readonly string[] = [
  ...DECLARED_CI_SECRETS.filter(isGitHubAppIdentifierName),
  ...DECLARED_CI_VARIABLES.filter(
    name => name === 'APPLE_ID' || name === 'APPLE_TEAM_ID',
  ),
]
const PRIVATE_INPUT_NAMES = new Set([
  ...DECLARED_CI_SECRETS,
  ...DECLARED_CI_VARIABLES,
  'client-id',
  'payload-token-client-id',
])

export function workflowExpressions(value: string): string[] {
  const expressions: string[] = []
  let start = -1
  let quoted = false
  for (let index = 0; index < value.length; index += 1) {
    if (start < 0) {
      if (value.startsWith('${{', index)) {
        start = index + 3
        index += 2
      }
    } else if (value.charCodeAt(index) === 39 /* "'" */) {
      if (quoted && value.charCodeAt(index + 1) === 39 /* "'" */) {
        index += 1
      } else {
        quoted = !quoted
      }
    } else if (!quoted && value.startsWith('}}', index)) {
      expressions.push(value.slice(start, index))
      start = -1
      index += 1
    }
  }
  return expressions
}

function isGitHubAppIdentifierName(name: string): boolean {
  return (
    (name.startsWith('VOWEN_ACTIONS_') ||
      name.startsWith('VOWEN_PR_') ||
      name.startsWith('VOWEN_RELEASE_')) &&
    (name.endsWith('_APP_ID') || name.endsWith('_CLIENT_ID'))
  )
}

function workflowExpressionTokens(expression: string): string[] {
  // Read quoted strings, names, and punctuation as separate tokens.
  return expression.match(/'(?:[^']|'')*'|[a-zA-Z_][\w-]*|\S/g) ?? []
}

function collectWorkflowReferences(
  tokens: readonly string[],
  found: Set<string>,
  config: { context: string; names: readonly string[] },
): void {
  for (let index = 0; index < tokens.length; index += 1) {
    if (
      tokens[index]!.toLowerCase() !== config.context ||
      tokens[index - 1] === '.'
    ) {
      continue
    }
    let name: string | undefined
    if (tokens[index + 1] === '.') {
      name = tokens[index + 2]
    } else if (
      tokens[index + 1] === '[' &&
      tokens[index + 3] === ']' &&
      tokens[index + 2]?.startsWith("'")
    ) {
      name = tokens[index + 2]!.slice(1, -1).replaceAll("''", "'")
    }
    const matched = config.names.find(secret => secret === name?.toUpperCase())
    if (matched) {
      found.add(matched)
    }
  }
}

function workflowReferences(
  source: string,
  config: { context: string; names: readonly string[] },
): string[] {
  const document = parseDocument(source)
  if (document.errors.length) {
    throw new Error(
      'Workflow YAML is invalid. Fix its syntax before checking credential references.',
    )
  }
  const found = new Set<string>()
  const pending: unknown[] = [document.toJS()]
  while (pending.length) {
    const value = pending.pop()
    if (typeof value === 'string') {
      // Keep quoted strings intact so braces inside them do not end the expression.
      for (const expression of workflowExpressions(value)) {
        const tokens = workflowExpressionTokens(expression)
        collectWorkflowReferences(tokens, found, config)
      }
    } else if (Array.isArray(value)) {
      pending.push(...value)
    } else if (value !== null && typeof value === 'object') {
      pending.push(...Object.values(value))
    }
  }
  return [...found].toSorted()
}

export function retiredWorkflowSecrets(source: string): string[] {
  return workflowReferences(source, {
    context: 'secrets',
    names: RETIRED_SECRETS,
  })
}

export function privateWorkflowVariables(source: string): string[] {
  return workflowReferences(source, {
    context: 'vars',
    names: DECLARED_CI_SECRETS.filter(
      name =>
        !DECLARED_CI_VARIABLES.includes(name) &&
        !SECRET_FIRST_VARIABLE_NAMES.includes(name),
    ),
  })
}

interface WorkflowReference {
  context: 'secrets' | 'vars'
  end: number
  name: string
  start: number
}

function workflowExpressionReferences(
  tokens: readonly string[],
): WorkflowReference[] {
  const references: WorkflowReference[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const context = tokens[index]?.toLowerCase()
    if (
      (context !== 'secrets' && context !== 'vars') ||
      tokens[index - 1] === '.'
    ) {
      continue
    }
    let end: number | undefined
    let name: string | undefined
    if (tokens[index + 1] === '.') {
      end = index + 2
      name = tokens[end]
    } else if (
      tokens[index + 1] === '[' &&
      tokens[index + 3] === ']' &&
      tokens[index + 2]?.startsWith("'")
    ) {
      end = index + 3
      name = tokens[index + 2]!.slice(1, -1).replaceAll("''", "'")
    }
    if (end !== undefined && name) {
      references.push({ context, end, name: name.toUpperCase(), start: index })
    }
  }
  return references
}

function workflowExpressionGrouping(tokens: readonly string[]): {
  closeByOpen: ReadonlyMap<number, number>
  depthBefore: readonly number[]
} {
  const closeByOpen = new Map<number, number>()
  const stack: number[] = []
  const depthBefore: number[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    depthBefore[index] = stack.length
    if (tokens[index] === '(') {
      stack.push(index)
    } else if (tokens[index] === ')') {
      const open = stack.pop()
      if (open !== undefined) {
        closeByOpen.set(open, index)
      }
    }
  }
  return { closeByOpen, depthBefore }
}

function containingExpressionOpen(
  closeByOpen: ReadonlyMap<number, number>,
  start: number,
  end: number,
): number | undefined {
  let containingOpen: number | undefined
  for (const [open, close] of closeByOpen) {
    if (
      open < start &&
      close > end &&
      (containingOpen === undefined || open > containingOpen)
    ) {
      containingOpen = open
    }
  }
  return containingOpen
}

function precedingLogicalOperators(config: {
  containingOpen: number | undefined
  depth: number
  depthBefore: readonly number[]
  operandStart: number
  tokens: readonly string[]
}): string[] {
  const cfg = { __proto__: null, ...config } as typeof config
  const operators: string[] = []
  for (
    let index = (cfg.containingOpen ?? -1) + 1;
    index < cfg.operandStart;
    index += 1
  ) {
    if (cfg.depthBefore[index] !== cfg.depth) {
      continue
    }
    if (cfg.tokens[index] === ',') {
      operators.length = 0
    } else if (
      (cfg.tokens[index] === '&' && cfg.tokens[index + 1] === '&') ||
      (cfg.tokens[index] === '|' && cfg.tokens[index + 1] === '|')
    ) {
      operators.push(cfg.tokens[index] === '&' ? '&&' : '||')
      index += 1
    }
  }
  return operators
}

function fallbackEscapesConjunction(
  tokens: readonly string[],
  start: number,
  end: number,
): boolean {
  const { closeByOpen, depthBefore } = workflowExpressionGrouping(tokens)
  let operandStart = start
  let operandEnd = end
  while (
    tokens[operandStart - 1] === '(' &&
    tokens[operandEnd + 1] === ')' &&
    closeByOpen.get(operandStart - 1) === operandEnd + 1
  ) {
    operandStart -= 1
    operandEnd += 1
  }
  for (;;) {
    const containingOpen = containingExpressionOpen(
      closeByOpen,
      operandStart,
      operandEnd,
    )
    const logicalOperators = precedingLogicalOperators({
      containingOpen,
      depth: depthBefore[operandStart] ?? 0,
      depthBefore,
      operandStart,
      tokens,
    })
    if (logicalOperators.includes('&&')) {
      return operandStart === start || logicalOperators.at(-1) !== '&&'
    }
    if (containingOpen === undefined) {
      return false
    }
    operandStart = containingOpen
    operandEnd = closeByOpen.get(containingOpen)!
  }
}

function collectVariablesWithoutSecretFallback(
  expression: string,
  found: Set<string>,
): void {
  const tokens = workflowExpressionTokens(expression)
  const references = workflowExpressionReferences(tokens)
  for (let index = 0; index < references.length; index += 1) {
    const reference = references[index]!
    if (
      reference.context !== 'vars' ||
      !SECRET_FIRST_VARIABLE_NAMES.includes(reference.name)
    ) {
      continue
    }
    const previous = references[index - 1]
    if (
      previous?.context === 'secrets' &&
      previous.name === reference.name &&
      tokens.slice(previous.end + 1, reference.start).join('') === '||' &&
      !fallbackEscapesConjunction(tokens, previous.start, reference.end)
    ) {
      continue
    }
    found.add(reference.name)
  }
}

export function workflowVariablesWithoutSecretFallback(
  source: string,
): string[] {
  const document = parseDocument(source)
  if (document.errors.length) {
    throw new Error(
      'Workflow YAML is invalid. Fix its syntax before checking credential references.',
    )
  }
  const found = new Set<string>()
  const pending: unknown[] = [document.toJS()]
  while (pending.length) {
    const value = pending.pop()
    if (typeof value === 'string') {
      for (const expression of workflowExpressions(value)) {
        collectVariablesWithoutSecretFallback(expression, found)
      }
    } else if (Array.isArray(value)) {
      pending.push(...value)
    } else if (value !== null && typeof value === 'object') {
      pending.push(...Object.values(value))
    }
  }
  return [...found].toSorted()
}

function embeddedCredentialField(
  name: string,
  field: unknown,
): string | undefined {
  if (!PRIVATE_INPUT_NAMES.has(name)) {
    return undefined
  }
  if (typeof field === 'string' || typeof field === 'number') {
    const text = String(field)
    if (text.trim() && !workflowExpressions(text).length) {
      return `${name} literal`
    }
  } else if (field !== null && typeof field === 'object') {
    const fallback: unknown = Reflect.get(field, 'default')
    if (fallback !== undefined && fallback !== null && fallback !== '') {
      return `${name} input default`
    }
  }
  return undefined
}

export function embeddedWorkflowCredentials(source: string): string[] {
  const document = parseDocument(source)
  if (document.errors.length) {
    throw new Error(
      'Workflow YAML is invalid. Fix its syntax before checking credential references.',
    )
  }
  const found = new Set<string>()
  // App client IDs use an Iv1. hex suffix or an Iv23 alphanumeric suffix.
  // Credential leak checks include YAML comments and keys.
  // oxlint-disable-next-line vowen/no-source-sniffing -- Leak scan.
  if (/\b(?:Iv1\.[a-f0-9]{16}|Iv23[A-Za-z0-9]{16})\b/u.test(source)) {
    found.add('GitHub App client identifier literal')
  }
  const pending: unknown[] = [document.toJS()]
  while (pending.length) {
    const value = pending.pop()
    if (Array.isArray(value)) {
      pending.push(...value)
    } else if (value !== null && typeof value === 'object') {
      const names = Object.keys(value)
      for (let index = 0, { length } = names; index < length; index += 1) {
        const name = names[index]!
        const field: unknown = Reflect.get(value, name)
        pending.push(field)
        const finding = embeddedCredentialField(name, field)
        if (finding) {
          found.add(finding)
        }
      }
    }
  }
  return [...found].toSorted()
}

export function checkWorkflowSecrets(directory: string): string[] {
  const findings: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      findings.push(...checkWorkflowSecrets(file))
    } else if (/\.ya?ml$/.test(entry.name)) {
      const source = readFileSync(file, 'utf8')
      for (const secret of retiredWorkflowSecrets(source)) {
        findings.push(`${file}: ${secret}`)
      }
      for (const secret of privateWorkflowVariables(source)) {
        findings.push(`${file}: vars.${secret}`)
      }
      for (const name of workflowVariablesWithoutSecretFallback(source)) {
        findings.push(`${file}: vars.${name} without secrets.${name} fallback`)
      }
      for (const finding of embeddedWorkflowCredentials(source)) {
        findings.push(`${file}: ${finding}`)
      }
    }
  }
  return findings.toSorted()
}

export function main(): number {
  const directory = path.join(REPO_ROOT, '.github')
  if (!existsSync(directory)) {
    return 0
  }
  const findings = checkWorkflowSecrets(directory)
  if (!findings.length) {
    return 0
  }
  logger.error(
    `Invalid workflow credentials in ${findings.join(', ')}. Use each declared credential context without embedded values. Remove retired references and credential defaults.`,
  )
  return 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'reject retired credentials, incorrect credential contexts, and embedded values',
  help: 'Usage: node .vowen/scripts/check/workflows-have-no-retired-secrets.mts',
  json: 'result',
}

/* c8 ignore start - CLI entry wiring. */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
