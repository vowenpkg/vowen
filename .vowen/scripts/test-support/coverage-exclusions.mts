import { parseSync } from 'rolldown/utils'

interface Node {
  type: string
  start: number
  end: number
  name?: string | undefined
  value?: unknown | undefined
  callee?: Node | undefined
  object?: Node | undefined
  property?: Node | undefined
  arguments?: Node[] | undefined
  properties?: Node[] | undefined
  key?: Node | undefined
  imported?: Node | undefined
  local?: Node | undefined
  source?: Node | undefined
  test?: Node | undefined
  consequent?: Node | undefined
  alternate?: Node | undefined
  specifiers?: Node[] | undefined
  [key: string]: unknown
}

export interface CoverageExclusion {
  line: number
  kind: string
}

/**
 * Require a nearby reason for coverage-dependent registrations and xfails.
 */
function parseTestSource(text: string): ReturnType<typeof parseSync> {
  let parsed = parseSync('test.mts', text)
  if (parsed.errors.length) {
    parsed = parseSync('test.tsx', text)
  }
  if (parsed.errors.length) {
    throw new Error('Cannot audit test exclusions: invalid test source')
  }
  return parsed
}

export function findCoverageExclusions(text: string): CoverageExclusion[] {
  const parsed = parseTestSource(text)
  const program = parsed.program as unknown as Node
  const names = new Set(['describe', 'it', 'suite', 'test'])
  for (const statement of program['body'] as Node[]) {
    if (
      statement.type !== 'ImportDeclaration' ||
      statement.source?.value !== 'vitest'
    ) {
      continue
    }
    for (const binding of statement.specifiers ?? []) {
      if (binding.type === 'ImportNamespaceSpecifier' && binding.local?.name) {
        names.add(binding.local.name)
      }
      if (names.has(binding.imported?.name ?? '') && binding.local?.name) {
        names.add(binding.local.name)
      }
    }
  }
  const findings: CoverageExclusion[] = []
  function root(node: Node | undefined): string | undefined {
    if (node?.type === 'Identifier') {
      return node.name
    }
    if (node?.type === 'MemberExpression') {
      return root(node.object)
    }
    if (node?.type === 'CallExpression') {
      return root(node.callee)
    }
    return undefined
  }
  function isCoverageAlias(node: Node): boolean {
    return Boolean(
      node.type === 'ConditionalExpression' &&
      node.test &&
      /coverage/i.test(text.slice(node.test.start, node.test.end)) &&
      (names.has(root(node.consequent) ?? '') ||
        names.has(root(node.alternate) ?? '')),
    )
  }
  function visit(node: Node): void {
    if (isCoverageAlias(node)) {
      record(node, 'coverage-dependent test alias')
    }
    if (node.type === 'CallExpression' && names.has(root(node.callee) ?? '')) {
      const kind = registrationKind(node, text)
      if (kind) {
        record(node, kind)
      }
    }
    const values = Object.values(node)
    for (let i = 0, { length } = values; i < length; i += 1) {
      const value = values[i]!
      for (const child of Array.isArray(value) ? value : [value]) {
        if (
          child !== null &&
          typeof child === 'object' &&
          typeof (child as Node).type === 'string'
        ) {
          visit(child as Node)
        }
      }
    }
  }
  function record(node: Node, kind: string): void {
    const line = text.slice(0, node.start).split(/\r?\n/).length
    const comments = parsed.comments.filter(
      comment =>
        comment.end <= node.start &&
        text.slice(comment.end, node.start).split(/\r?\n/).length <= 4,
    )
    if (
      !comments.some(comment =>
        /test-exclusion:\s*\S.{19,}/.test(comment.value),
      )
    ) {
      findings.push({ line, kind })
    }
  }
  visit(program)
  return findings
}
function optionKind(node: Node, text: string): string | undefined {
  for (const argument of node.arguments ?? []) {
    if (argument.type !== 'ObjectExpression') {
      continue
    }
    for (const property of argument.properties ?? []) {
      const key = property.key?.name ?? property.key?.value
      const value = property.value as Node | undefined
      if (!value) {
        continue
      }
      if (key === 'fails' && value.value !== false) {
        return 'expected failure'
      }
      if (
        key === 'skip' &&
        /coverage/i.test(text.slice(value.start, value.end))
      ) {
        return 'coverage-dependent test'
      }
    }
  }
  return undefined
}

function registrationKind(node: Node, text: string): string | undefined {
  const expression = node.callee
  if (expression?.type === 'MemberExpression') {
    const method = expression.property?.name ?? ''
    if (method === 'fails') {
      return 'expected failure'
    }
    const argument = node.arguments?.[0]
    if (
      ['skipIf', 'runIf'].includes(method) &&
      argument &&
      /coverage/i.test(text.slice(argument.start, argument.end))
    ) {
      return 'coverage-dependent test'
    }
  }
  return optionKind(node, text)
}
