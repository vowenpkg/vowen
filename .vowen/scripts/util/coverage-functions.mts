import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'

import type { CoverageFileFinal, foldChildrenTier } from './coverage-merge.mts'

interface Point {
  line: number
  column: number | null
}

interface FunctionBody {
  start: Point
  end: Point
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function sourcePoint(lines: number[], offset: number): Point {
  let low = 0
  let high = lines.length
  while (low + 1 < high) {
    const middle = (low + high) >>> 1
    if (lines[middle]! <= offset) {
      low = middle
    } else {
      high = middle
    }
  }
  return { line: low + 1, column: offset - lines[low]! }
}

function collectBodies(ast: unknown, source: string): FunctionBody[] {
  const bodies: FunctionBody[] = []
  const lines = [0]
  for (let index = 0, { length } = source; index < length; index += 1) {
    if (source.charCodeAt(index) === 10) {
      lines.push(index + 1)
    }
  }
  const pending = [ast]
  while (pending.length) {
    const node = record(pending.pop())
    if (!node) {
      continue
    }
    if (
      node['type'] === 'ArrowFunctionExpression' ||
      node['type'] === 'FunctionDeclaration' ||
      node['type'] === 'FunctionExpression'
    ) {
      const body = record(node['body'])
      if (
        typeof body?.['start'] === 'number' &&
        typeof body['end'] === 'number'
      ) {
        bodies.push({
          start: sourcePoint(lines, body['start']),
          end: sourcePoint(lines, body['end']),
        })
      }
    }
    const children = Object.values(node)
    for (let index = 0, { length } = children; index < length; index += 1) {
      const child = children[index]
      if (Array.isArray(child)) {
        pending.push(...child)
      } else if (record(child)) {
        pending.push(child)
      }
    }
  }
  return bodies
}

function functionBodyId(
  value: unknown,
  bodies: FunctionBody[],
): number | undefined {
  const loc = record(record(value)?.['loc'])
  const start = record(loc?.['start'])
  const end = record(loc?.['end'])
  if (!start || !end) {
    return undefined
  }
  const matches = bodies.flatMap((body, index) =>
    start['line'] === body.start.line &&
    start['column'] === body.start.column &&
    end['line'] === body.end.line &&
    (end['column'] === body.end.column ||
      end['column'] === null ||
      end['column'] === Infinity)
      ? [index]
      : [],
  )
  return matches.length === 1 ? matches[0] : undefined
}

function indexFunctions(
  entry: CoverageFileFinal,
  bodies: FunctionBody[],
): Map<number, string | undefined> {
  const result = new Map<number, string | undefined>()
  for (const [id, value] of Object.entries(entry.fnMap ?? {})) {
    const body = functionBodyId(value, bodies)
    if (body !== undefined) {
      result.set(body, result.has(body) ? undefined : id)
    }
  }
  return result
}

export async function mergeSourceFunctionHits(
  reference: CoverageFileFinal,
  incoming: CoverageFileFinal,
  source: string,
): Promise<CoverageFileFinal> {
  const { parseAstAsync } = await import('vitest/node')
  const bodies = collectBodies(
    await parseAstAsync(stripTypeScriptTypes(source, { mode: 'strip' })),
    source,
  )
  const left = indexFunctions(reference, bodies)
  const right = indexFunctions(incoming, bodies)
  const counts = { ...reference.f }
  for (const [body, id] of left) {
    const incomingId = right.get(body)
    if (id === undefined || incomingId === undefined || counts[id] !== 0) {
      continue
    }
    const hits = incoming.f?.[incomingId]
    if (hits !== undefined && Number.isFinite(hits) && hits > 0) {
      counts[id] = hits
    }
  }
  return { ...reference, f: counts }
}

export async function foldSourceFunctionHits(
  main: Parameters<typeof foldChildrenTier>[0],
  isolated: Parameters<typeof foldChildrenTier>[0],
  children: Parameters<typeof foldChildrenTier>[0],
): Promise<void> {
  for (const [filename, child] of Object.entries(children)) {
    if (!Object.values(child.f ?? {}).some(hits => hits > 0)) {
      continue
    }
    let source: string | undefined
    for (const tier of [main, isolated]) {
      const entry = tier[filename]
      if (!entry || !Object.values(entry.f ?? {}).some(hits => hits === 0)) {
        continue
      }
      try {
        source ??= await readFile(filename, 'utf8')
        tier[filename] = await mergeSourceFunctionHits(entry, child, source)
      } catch {
        continue
      }
    }
  }
}
