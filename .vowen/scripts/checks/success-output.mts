import { tryParse } from '../../../packages/ai/catalog/hooks/vowen/_shared/ast/core.mts'
import type { AcornNode } from '../../../packages/ai/catalog/hooks/vowen/_shared/ast/core.mts'

export interface SuccessOutputFinding {
  line: number
  kind: 'success-output' | 'parse-error'
}

function astNode(value: unknown): value is AcornNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof value.type === 'string' &&
    'start' in value &&
    typeof value.start === 'number'
  )
}

function astChildren(node: AcornNode): AcornNode[] {
  const children: AcornNode[] = []
  const values = Object.values(node)
  for (let i = 0, { length } = values; i < length; i += 1) {
    const value = values[i]!
    if (astNode(value)) {
      children.push(value)
    } else if (Array.isArray(value)) {
      for (const child of value) {
        if (astNode(child)) {
          children.push(child)
        }
      }
    }
  }
  return children
}

function nodeName(value: unknown): string | undefined {
  return astNode(value) &&
    value.type === 'Identifier' &&
    typeof value['name'] === 'string'
    ? value['name']
    : undefined
}

function importedNames(
  tree: AcornNode,
  suffix: string,
  name: string,
): Set<string> {
  const names = new Set<string>()
  for (const node of astChildren(tree)) {
    if (node.type !== 'ImportDeclaration' || !astNode(node['source'])) {
      continue
    }
    const source = node['source']['value']
    if (
      typeof source !== 'string' ||
      !(
        source === suffix ||
        source.endsWith(`/${suffix}`) ||
        source.endsWith(`/${suffix}.mts`)
      )
    ) {
      continue
    }
    for (const specifier of astChildren(node)) {
      if (nodeName(specifier['imported']) === name) {
        const local = nodeName(specifier['local'])
        if (local) {
          names.add(local)
        }
      }
    }
  }
  return names
}

function callUses(value: unknown, names: Set<string>): boolean {
  if (!astNode(value) || value.type !== 'CallExpression') {
    return false
  }
  const name = nodeName(value['callee'])
  return name !== undefined && names.has(name)
}

function humanBranch(
  value: AcornNode,
  agents: Set<string>,
  branch: 'true' | 'false',
): boolean {
  if (value.type === 'UnaryExpression' && value['operator'] === '!') {
    return humanBranch(
      value['argument'] as AcornNode,
      agents,
      branch === 'true' ? 'false' : 'true',
    )
  }
  if (
    value.type === 'LogicalExpression' &&
    value['operator'] === '&&' &&
    branch === 'true'
  ) {
    return (
      humanBranch(value['left'] as AcornNode, agents, branch) ||
      humanBranch(value['right'] as AcornNode, agents, branch)
    )
  }
  return branch === 'false' && callUses(value, agents)
}

function bindingNames(value: AcornNode): string[] {
  const name = nodeName(value)
  if (name) {
    return [name]
  }
  if (value.type === 'AssignmentPattern') {
    return bindingNames(value['left'] as AcornNode)
  }
  if (value.type === 'RestElement') {
    return bindingNames(value['argument'] as AcornNode)
  }
  if (value.type === 'Property') {
    return bindingNames(value['value'] as AcornNode)
  }
  if (value.type === 'ArrayPattern' || value.type === 'ObjectPattern') {
    return astChildren(value).flatMap(bindingNames)
  }
  return []
}

function scopeLoggers(
  node: AcornNode,
  getters: Set<string>,
  inherited: Set<string>,
): Set<string> {
  if (
    node.type !== 'Program' &&
    node.type !== 'BlockStatement' &&
    !node.type.includes('Function')
  ) {
    return inherited
  }
  const loggers = new Set(inherited)
  function collect(current: AcornNode): void {
    if (
      current !== node &&
      (current.type.includes('Function') || current.type === 'BlockStatement')
    ) {
      return
    }
    if (current.type === 'VariableDeclarator') {
      for (const name of bindingNames(current['id'] as AcornNode)) {
        loggers.delete(name)
      }
      const name = nodeName(current['id'])
      if (name && callUses(current['init'], getters)) {
        loggers.add(name)
      }
    }
    for (const child of astChildren(current)) {
      collect(child)
    }
  }
  if (Array.isArray(node['params'])) {
    for (const param of node['params']) {
      for (const name of bindingNames(param as AcornNode)) {
        loggers.delete(name)
      }
    }
  }
  collect(node)
  return loggers
}

function isSuccessCall(node: AcornNode, loggers: Set<string>): boolean {
  if (node.type !== 'CallExpression' || !astNode(node['callee'])) {
    return false
  }
  const callee = node['callee']
  if (callee.type !== 'MemberExpression' || !astNode(callee['property'])) {
    return false
  }
  const method = callee['computed']
    ? callee['property']['value']
    : nodeName(callee['property'])
  return method === 'success' && loggers.has(nodeName(callee['object']) ?? '')
}

function shadowsAgent(node: AcornNode, agents: Set<string>): boolean {
  if (node.type === 'ImportDeclaration') {
    return false
  }
  if (
    node.type === 'VariableDeclarator' &&
    bindingNames(node['id'] as AcornNode).some(name => agents.has(name))
  ) {
    return true
  }
  if (
    (node.type.includes('Function') || node.type === 'CatchClause') &&
    astChildren(node).some(child =>
      bindingNames(child).some(name => agents.has(name)),
    )
  ) {
    return true
  }
  return astChildren(node).some(child => shadowsAgent(child, agents))
}

export function scanSuccessOutput(source: string): SuccessOutputFinding[] {
  const tree = tryParse(source)
  if (!tree) {
    return [{ line: 1, kind: 'parse-error' }]
  }
  const getters = importedNames(tree, 'logger/default', 'getDefaultLogger')
  const agents = importedNames(tree, 'env/agents', 'isAgent')
  if (shadowsAgent(tree, agents)) {
    agents.clear()
  }
  const findings: SuccessOutputFinding[] = []
  function visit(
    node: AcornNode,
    context: { human: boolean; loggers: Set<string> },
  ): void {
    let { human } = context
    const loggers = scopeLoggers(node, getters, context.loggers)
    if (node.type.includes('Function')) {
      human = false
    }
    if (node.type === 'IfStatement') {
      if (astNode(node['test'])) {
        visit(node['test'], { human, loggers })
      }
      if (astNode(node['consequent'])) {
        visit(node['consequent'], {
          human:
            human || humanBranch(node['test'] as AcornNode, agents, 'true'),
          loggers,
        })
      }
      if (astNode(node['alternate'])) {
        visit(node['alternate'], {
          human:
            human || humanBranch(node['test'] as AcornNode, agents, 'false'),
          loggers,
        })
      }
      return
    }
    if (!human && isSuccessCall(node, loggers)) {
      findings.push({
        line: source.slice(0, node.start).split(/\r?\n/).length,
        kind: 'success-output',
      })
    }
    for (const child of astChildren(node)) {
      visit(child, { human, loggers })
    }
  }
  visit(tree, { human: false, loggers: new Set() })
  return findings
}
