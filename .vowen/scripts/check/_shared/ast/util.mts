import path from 'node:path'

import { parseSync } from 'rolldown/utils'

import { parseCommands } from '../../../../../packages/ai/catalog/hooks/vowen/_shared/shell/command.mts'

interface AstNode {
  readonly [key: string]: unknown
  readonly type: string
}

export type InvocationEvidence = readonly string[]
export type InvocationMatcher = ReadonlyArray<readonly string[]>

const ARGV_CALL_NAMES = new Set([
  'command',
  'commandSync',
  'execa',
  'execFile',
  'execFileSync',
  'run',
  'runCommand',
  'runScript',
  'runSync',
  'spawn',
  'spawnSync',
])

const SHELL_COMMAND_CALL_NAMES = new Set(['exec', 'execSync'])
const SCRIPT_RUNNER_EVAL_OPTIONS = new Set(['--eval', '--print', '-e', '-p'])
const SCRIPT_RUNNER_VALUE_OPTIONS = new Set([
  '--experimental-loader',
  '--import',
  '--loader',
  '--require',
  '-r',
])
const SCRIPT_RUNNERS = new Set(['bun', 'node', 'tsx'])

function isAstNode(value: unknown): value is AstNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { type?: unknown | undefined }).type === 'string'
  )
}

function staticString(node: AstNode): string | undefined {
  if (node.type === 'Literal' && typeof node['value'] === 'string') {
    return node['value']
  }
  if (node.type !== 'TemplateLiteral') {
    return undefined
  }
  const expressions = node['expressions']
  const quasis = node['quasis']
  if (
    !Array.isArray(expressions) ||
    expressions.length > 0 ||
    !Array.isArray(quasis) ||
    quasis.length !== 1
  ) {
    return undefined
  }
  const quasi = quasis[0]
  if (!isAstNode(quasi)) {
    return undefined
  }
  const value = quasi['value']
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const cooked = (value as { cooked?: unknown | undefined }).cooked
  return typeof cooked === 'string' ? cooked : undefined
}

function pushNodeChildren(pending: AstNode[], node: AstNode): void {
  const children = Object.values(node)
  for (let i = children.length - 1; i >= 0; i -= 1) {
    const child = children[i]
    if (Array.isArray(child)) {
      for (let j = child.length - 1; j >= 0; j -= 1) {
        if (isAstNode(child[j])) {
          pending.push(child[j])
        }
      }
    } else if (isAstNode(child)) {
      pending.push(child)
    }
  }
}

function expressionNode(node: AstNode): AstNode {
  if (
    node.type === 'ChainExpression' ||
    node.type === 'ParenthesizedExpression' ||
    node.type === 'TSAsExpression' ||
    node.type === 'TSTypeAssertion'
  ) {
    const expression = node['expression']
    return isAstNode(expression) ? expressionNode(expression) : node
  }
  return node
}

function isProcessExecPath(node: AstNode): boolean {
  const value = expressionNode(node)
  if (value.type !== 'MemberExpression' || value['computed']) {
    return false
  }
  const object = value['object']
  const property = value['property']
  return (
    isAstNode(object) &&
    object.type === 'Identifier' &&
    object['name'] === 'process' &&
    isAstNode(property) &&
    property.type === 'Identifier' &&
    property['name'] === 'execPath'
  )
}

function staticStringArray(node: AstNode): string[] | undefined {
  const value = expressionNode(node)
  const elements = value['elements']
  if (value.type !== 'ArrayExpression' || !Array.isArray(elements)) {
    return undefined
  }
  const strings: string[] = []
  for (const element of elements) {
    if (!isAstNode(element)) {
      return undefined
    }
    const item = staticString(expressionNode(element))
    if (item === undefined) {
      return undefined
    }
    strings.push(item)
  }
  return strings
}

function callArguments(call: AstNode): AstNode[] {
  const args = call['arguments']
  return Array.isArray(args) ? args.filter(isAstNode) : []
}

function argvCallEvidence(call: AstNode): InvocationEvidence | undefined {
  const args = callArguments(call)
  const commandNode = args[0]
  if (commandNode === undefined) {
    return undefined
  }
  const command =
    staticString(expressionNode(commandNode)) ??
    (isProcessExecPath(commandNode) ? 'node' : undefined)
  if (command === undefined) {
    return undefined
  }
  const argvNode = args[1]
  const argv = argvNode === undefined ? [] : staticStringArray(argvNode)
  return argv === undefined ? [command] : [command, ...argv]
}

function shellCallEvidence(call: AstNode): InvocationEvidence[] {
  const commandNode = callArguments(call)[0]
  if (commandNode === undefined) {
    return []
  }
  const command = staticString(expressionNode(commandNode))
  return command === undefined ? [] : shellInvocationEvidence(command)
}

function calleeName(call: AstNode): string | undefined {
  const callee = call['callee']
  if (!isAstNode(callee)) {
    return undefined
  }
  if (callee.type === 'Identifier') {
    const name = callee['name']
    return typeof name === 'string' ? name : undefined
  }
  if (callee.type !== 'MemberExpression') {
    return undefined
  }
  const property = callee['property']
  if (!isAstNode(property)) {
    return undefined
  }
  if (property.type === 'Identifier') {
    const name = property['name']
    return typeof name === 'string' ? name : undefined
  }
  return staticString(property)
}

function commandTokens(command: {
  readonly args: readonly string[]
  readonly binary: string
}): string[] {
  return [command.binary, ...command.args]
}

export function shellInvocationEvidence(source: string): InvocationEvidence[] {
  return parseCommands(source).map(command => commandTokens(command))
}

export function buildInvocationMatcher(
  invocationNames: readonly string[],
): InvocationMatcher {
  const sets: string[][] = []
  for (const name of invocationNames) {
    const commands = parseCommands(name)
    if (commands.length === 1) {
      sets.push(commandTokens(commands[0]!))
    }
  }
  return sets
}

function startsWithTokens(
  tokens: readonly string[],
  expected: readonly string[],
): boolean {
  return expected.every((token, index) => tokens[index] === token)
}

function runnerOptionMatches(token: string, option: string): boolean {
  if (token === option || token.startsWith(`${option}=`)) {
    return true
  }
  return option.length === 2 && token.startsWith(option)
}

function matchingRunnerOption(
  token: string,
  config: ReadonlySet<string>,
): string | undefined {
  for (const option of config) {
    if (runnerOptionMatches(token, option)) {
      return option
    }
  }
  return undefined
}

function invocationEndIndex(
  tokens: readonly string[],
  expected: readonly string[],
): number | undefined {
  if (expected.length === 0 || tokens.length < expected.length) {
    return undefined
  }
  if (startsWithTokens(tokens, expected)) {
    return expected.length
  }
  if (expected.length !== 1 || !SCRIPT_RUNNERS.has(path.basename(tokens[0]!))) {
    return undefined
  }
  let index = 1
  while (index < tokens.length && tokens[index]!.startsWith('-')) {
    const token = tokens[index]!
    if (token === '--') {
      index += 1
      break
    }
    if (matchingRunnerOption(token, SCRIPT_RUNNER_EVAL_OPTIONS) !== undefined) {
      return undefined
    }
    const valueOption = matchingRunnerOption(token, SCRIPT_RUNNER_VALUE_OPTIONS)
    if (
      valueOption !== undefined &&
      token === valueOption &&
      !token.includes('=')
    ) {
      index += 1
    }
    index += 1
  }
  return tokens[index] === expected[0] ? index + 1 : undefined
}

function flagMatches(token: string, flag: string): boolean {
  return token === flag || token.startsWith(`${flag}=`)
}

export function invocationEvidenceHasFlag(
  evidence: readonly InvocationEvidence[],
  invocationNames: readonly string[],
  flag: string,
): boolean {
  return invocationMatcherHasFlag(
    evidence,
    buildInvocationMatcher(invocationNames),
    flag,
  )
}

export function invocationMatcherHasFlag(
  evidence: readonly InvocationEvidence[],
  matcher: InvocationMatcher,
  flag: string,
): boolean {
  return evidence.some(tokens => {
    return matcher.some(expected => {
      const endIndex = invocationEndIndex(tokens, expected)
      return (
        endIndex !== undefined &&
        tokens.some(
          (token, tokenIndex) =>
            tokenIndex >= endIndex && flagMatches(token, flag),
        )
      )
    })
  })
}

export function invocationEvidenceHasInvocation(
  evidence: readonly InvocationEvidence[],
  invocationNames: readonly string[],
): boolean {
  return invocationMatcherHasInvocation(
    evidence,
    buildInvocationMatcher(invocationNames),
  )
}

export function invocationMatcherHasInvocation(
  evidence: readonly InvocationEvidence[],
  matcher: InvocationMatcher,
): boolean {
  return evidence.some(tokens =>
    matcher.some(
      expected => invocationEndIndex(tokens, expected) !== undefined,
    ),
  )
}

export function shellHasInvocation(
  source: string,
  invocationNames: readonly string[],
  options: { readonly flag?: string | undefined } = {},
): boolean {
  const { flag } = options
  const evidence = shellInvocationEvidence(source)
  if (flag !== undefined) {
    return invocationEvidenceHasFlag(evidence, invocationNames, flag)
  }
  return invocationEvidenceHasInvocation(evidence, invocationNames)
}

export function sourceInvocationEvidence(
  source: string,
  options?: { readonly filePath?: string | undefined } | undefined,
): InvocationEvidence[] {
  const { filePath = 'source.mts' } = {
    __proto__: null,
    ...options,
  } as NonNullable<typeof options>
  const parsed = parseSync(filePath, source)
  if (parsed.errors.length > 0) {
    return []
  }
  if (!isAstNode(parsed.program)) {
    return []
  }
  const evidence: InvocationEvidence[] = []
  const pending: AstNode[] = [parsed.program]
  while (pending.length > 0) {
    const node = pending.pop()!
    if (node.type === 'CallExpression') {
      const name = calleeName(node)
      if (name !== undefined) {
        if (ARGV_CALL_NAMES.has(name)) {
          const invocation = argvCallEvidence(node)
          if (invocation !== undefined) {
            evidence.push(invocation)
          }
        } else if (SHELL_COMMAND_CALL_NAMES.has(name)) {
          evidence.push(...shellCallEvidence(node))
        }
      }
    }
    pushNodeChildren(pending, node)
  }
  return evidence
}
