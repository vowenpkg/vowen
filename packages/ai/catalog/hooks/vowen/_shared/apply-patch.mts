import path from 'node:path'

import { tryParse } from './ast/core.mts'
import type { AcornNode } from './ast/core.mts'

export const APPLY_PATCH_FILE_MARKERS: readonly string[] = [
  '*** Add File: ',
  '*** Delete File: ',
  '*** Move to: ',
  '*** Update File: ',
]

const BEGIN_PATCH = '*** Begin Patch'
const END_PATCH = '*** End Patch'

/**
 * Resolve relative apply-patch headers against the command's working folder.
 */
export function applyPatchBaseDir(command: string, cwd: string): string {
  const match = /^\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s&]+))\s*&&/.exec(command)
  if (!match) {
    return cwd
  }
  const dir = match[1] ?? match[2] ?? match[3]!
  return path.isAbsolute(dir) ? dir : path.resolve(cwd, dir)
}

/**
 * Extract file headers from one complete apply-patch envelope.
 */
export function extractApplyPatchPaths(patchText: string): string[] {
  const lines = patchText.split(/\r?\n/)
  const begin = lines.indexOf(BEGIN_PATCH)
  if (begin === -1) {
    return []
  }
  const end = lines.indexOf(END_PATCH, begin + 1)
  if (end === -1) {
    return []
  }
  const paths: string[] = []
  for (let i = begin + 1; i < end; i += 1) {
    const line = lines[i]!.trimEnd()
    for (
      let markerIndex = 0, { length: markerCount } = APPLY_PATCH_FILE_MARKERS;
      markerIndex < markerCount;
      markerIndex += 1
    ) {
      const marker = APPLY_PATCH_FILE_MARKERS[markerIndex]!
      if (line.startsWith(marker)) {
        const filePath = line.slice(marker.length).trim()
        if (filePath) {
          paths.push(filePath)
        }
      }
    }
  }
  return paths
}

function staticString(node: AcornNode): string | undefined {
  if (node.type === 'Literal') {
    const value = node['value']
    return typeof value === 'string' ? value : undefined
  }
  if (node.type !== 'TemplateLiteral') {
    return undefined
  }
  const expressions = node['expressions']
  if (!Array.isArray(expressions) || expressions.length > 0) {
    return undefined
  }
  const quasis = node['quasis']
  if (!Array.isArray(quasis)) {
    return undefined
  }
  let value = ''
  for (const quasi of quasis) {
    if (!quasi || typeof quasi !== 'object') {
      return undefined
    }
    const rawValue = (quasi as AcornNode)['value']
    if (!rawValue || typeof rawValue !== 'object') {
      return undefined
    }
    const cooked = (rawValue as { cooked?: unknown | undefined }).cooked
    if (typeof cooked !== 'string') {
      return undefined
    }
    value += cooked
  }
  return value
}

function staticStringFromDeclarator(
  declaration: unknown,
): { name: string; value: string } | undefined {
  if (!declaration || typeof declaration !== 'object') {
    return undefined
  }
  const id = (declaration as AcornNode)['id']
  const init = (declaration as AcornNode)['init']
  if (!id || typeof id !== 'object' || !init || typeof init !== 'object') {
    return undefined
  }
  const name = (id as AcornNode)['name']
  const value = staticString(init as AcornNode)
  return typeof name === 'string' && value !== undefined
    ? { name, value }
    : undefined
}

function memberCallIsApplyPatch(node: AcornNode): boolean {
  const callee = node['callee']
  if (!callee || typeof callee !== 'object') {
    return false
  }
  const member = callee as AcornNode
  if (member.type !== 'MemberExpression' || member['computed'] === true) {
    return false
  }
  const object = member['object']
  const property = member['property']
  return (
    !!object &&
    typeof object === 'object' &&
    (object as AcornNode).type === 'Identifier' &&
    (object as AcornNode)['name'] === 'tools' &&
    !!property &&
    typeof property === 'object' &&
    (property as AcornNode).type === 'Identifier' &&
    (property as AcornNode)['name'] === 'apply_patch'
  )
}

function staticPatchArgument(
  argument: unknown,
  constants: ReadonlyMap<string, string>,
): string | undefined {
  if (!argument || typeof argument !== 'object') {
    return undefined
  }
  const node = argument as AcornNode
  const value = staticString(node)
  if (value !== undefined) {
    return value
  }
  if (node.type !== 'Identifier') {
    return undefined
  }
  const name = node['name']
  return typeof name === 'string' ? constants.get(name) : undefined
}

function visitCallArguments(
  args: unknown,
  constants: ReadonlyMap<string, string>,
  patches: string[],
): void {
  if (!Array.isArray(args)) {
    return
  }
  for (const argument of args) {
    visitExecutedExpression(argument, constants, patches)
  }
}

function visitApplyPatchCall(
  node: AcornNode,
  constants: ReadonlyMap<string, string>,
  patches: string[],
): void {
  const args = node['arguments']
  if (!Array.isArray(args) || args.length !== 1) {
    return
  }
  const patch = staticPatchArgument(args[0], constants)
  if (patch !== undefined) {
    patches.push(patch)
  }
}

function visitExecutedExpression(
  node: unknown,
  constants: ReadonlyMap<string, string>,
  patches: string[],
): void {
  if (!node || typeof node !== 'object') {
    return
  }
  const current = node as AcornNode
  switch (current.type) {
    case 'CallExpression':
      if (memberCallIsApplyPatch(current)) {
        visitApplyPatchCall(current, constants, patches)
      } else {
        visitCallArguments(current['arguments'], constants, patches)
      }
      return
    case 'AwaitExpression':
      visitExecutedExpression(current['argument'], constants, patches)
      return
    case 'SequenceExpression':
      visitCallArguments(current['expressions'], constants, patches)
      return
    case 'ParenthesizedExpression':
    case 'TSAsExpression':
    case 'TSTypeAssertion':
      visitExecutedExpression(current['expression'], constants, patches)
      return
    default:
      return
  }
}

function visitTopLevelStatement(
  node: unknown,
  constants: Map<string, string>,
  patches: string[],
): void {
  if (!node || typeof node !== 'object') {
    return
  }
  const statement = node as AcornNode
  if (statement.type === 'VariableDeclaration') {
    const declarations = statement['declarations']
    if (statement['kind'] === 'const') {
      if (Array.isArray(declarations)) {
        for (const item of declarations) {
          const declaration = staticStringFromDeclarator(item)
          if (declaration) {
            constants.set(declaration.name, declaration.value)
          }
        }
      }
    }
    if (Array.isArray(declarations)) {
      for (const declaration of declarations) {
        if (declaration !== null && typeof declaration === 'object') {
          visitExecutedExpression(
            (declaration as AcornNode)['init'],
            constants,
            patches,
          )
        }
      }
    }
    return
  }
  if (statement.type === 'ExpressionStatement') {
    visitExecutedExpression(statement['expression'], constants, patches)
  }
}

/**
 * Extract static patch arguments from executed top-level calls.
 */
export function extractApplyPatchWrappers(command: string): string[] {
  const program = tryParse(command)
  if (!program || program.type !== 'Program') {
    return []
  }
  const body = program['body']
  if (!Array.isArray(body)) {
    return []
  }
  const constants = new Map<string, string>()
  const patches: string[] = []
  for (const statement of body) {
    visitTopLevelStatement(statement, constants, patches)
  }
  return patches
}

/**
 * Resolve every file header in an apply-patch envelope.
 */
export function extractApplyPatchTargets(
  patchText: string,
  cwd: string,
): string[] {
  const base = applyPatchBaseDir(patchText, cwd)
  return extractApplyPatchPaths(patchText).map(filePath =>
    path.resolve(base, filePath),
  )
}
