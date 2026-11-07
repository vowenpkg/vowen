import { readFileSync, writeFileSync } from 'node:fs'

import { parseSync } from 'rolldown/utils'

export function repairWindowsPlatformLiteral(file: string): boolean {
  const source = readFileSync(file, 'utf8')
  const parsed = parseSync(file, source)
  if (parsed.errors.length) {
    return false
  }
  const ranges = findPlatformRanges(parsed.program)
  if (!ranges.length || hasUnsafeProcessIdentifier(parsed.program, ranges)) {
    return false
  }
  let output = source
  for (let index = ranges.length - 1; index >= 0; index -= 1) {
    const range = ranges[index]!
    output = `${output.slice(0, range.start)}${range.negated ? '!isWin32()' : 'isWin32()'}${output.slice(range.end)}`
  }
  const shebang = output.startsWith('#!') ? output.indexOf('\n') + 1 : 0
  output = `${output.slice(0, shebang)}import { isWin32 } from '@fleet/lib-stable/constants/platform'\n${output.slice(shebang)}`
  writeFileSync(file, output)
  return true
}

interface Range {
  readonly end: number
  readonly negated: boolean
  readonly process: Record<string, unknown>
  readonly start: number
}
function findPlatformRanges(node: unknown): Range[] {
  const ranges: Range[] = []
  visit(node, item => {
    if (prop(item, 'type') !== 'BinaryExpression') {
      return
    }
    const op = String(prop(item, 'operator'))
    const left = prop(item, 'left')
    const right = prop(item, 'right')
    const leftProcess = platformProcess(left)
    const rightProcess = platformProcess(right)
    if (
      !['===', '!=='].includes(op) ||
      !((leftProcess && win32(right)) || (rightProcess && win32(left)))
    ) {
      return
    }
    ranges.push({
      end: prop(item, 'end') as number,
      negated: op.includes('!'),
      process: leftProcess ?? rightProcess!,
      start: prop(item, 'start') as number,
    })
  })
  return ranges
}
function platformProcess(node: unknown): Record<string, unknown> | undefined {
  const process = prop(node, 'object')
  if (
    prop(node, 'type') === 'MemberExpression' &&
    prop(process, 'type') === 'Identifier' &&
    prop(process, 'name') === 'process' &&
    prop(prop(node, 'property'), 'name') === 'platform' &&
    prop(node, 'computed') === false
  ) {
    return process as Record<string, unknown>
  }
  return undefined
}
function win32(node: unknown): boolean {
  return prop(node, 'type') === 'Literal' && prop(node, 'value') === 'win32'
}
function hasUnsafeProcessIdentifier(
  node: unknown,
  ranges: readonly Range[],
): boolean {
  let found = false
  const transformed = new Set(ranges.map(range => range.process))
  visit(node, item => {
    if (
      prop(item, 'type') === 'Identifier' &&
      prop(item, 'name') === 'process' &&
      !transformed.has(item)
    ) {
      found = true
    }
  })
  return found || hasIsWin32Identifier(node)
}
function hasIsWin32Identifier(node: unknown): boolean {
  let found = false
  visit(node, item => {
    if (
      prop(item, 'type') === 'Identifier' &&
      prop(item, 'name') === 'isWin32'
    ) {
      found = true
    }
  })
  return found
}
function visit(
  node: unknown,
  callback: (node: Record<string, unknown>) => void,
): void {
  if (node === null || typeof node !== 'object') {
    return
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      visit(item, callback)
    }
    return
  }
  const item = node as Record<string, unknown>
  callback(item)
  const values = Object.values(item)
  for (let index = 0, { length } = values; index < length; index += 1) {
    visit(values[index], callback)
  }
}
function prop(node: unknown, key: string): unknown {
  return node !== null && typeof node === 'object'
    ? (node as Record<string, unknown>)[key]
    : undefined
}
