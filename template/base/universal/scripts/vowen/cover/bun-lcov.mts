import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

interface BunLcovRecord {
  file: string
  lines: Map<number, number>
  definitions: Map<string, string[]>
  hits: Map<string, number[]>
  lineTotal?: number | undefined
  functionTotal?: number | undefined
  functionCovered?: number | undefined
}

interface BunLcovFunctionSummary {
  total: number
  covered: number
}

interface BunLcovMergedRecord {
  lines: Map<number, number>
  functions: Map<string, { name: string; hits: number }>
  summary?: BunLcovFunctionSummary | undefined
}

function bunLcovNumber(value: string, file: string): number {
  const number = Number(value)
  if (!/^\d+$/u.test(value) || !Number.isSafeInteger(number)) {
    throw new Error(
      `Invalid Bun coverage counter. Where: ${file}. Saw ${value}; wanted a nonnegative integer. Fix: regenerate the lane report.`,
    )
  }
  return number
}

function addBunLcovHits(left: number, right: number, file: string): number {
  const total = left + right
  if (!Number.isSafeInteger(total)) {
    throw new Error(
      `Invalid merged Bun coverage counter. Where: ${file}. Saw ${total}; wanted a safe integer. Fix: regenerate the lane reports.`,
    )
  }
  return total
}

function validateBunLcovRecord(record: BunLcovRecord): void {
  const definitions = [...record.definitions.values()].flat()
  if (new Set(definitions).size !== definitions.length) {
    throw new Error(
      `Ambiguous Bun coverage functions. Where: ${record.file}. Saw duplicate function definitions; wanted distinct function identities. Fix: regenerate the lane report with distinct function locations or names.`,
    )
  }
  if (
    (record.lineTotal !== undefined &&
      record.lineTotal !== record.lines.size) ||
    (record.functionTotal !== undefined &&
      definitions.length > 0 &&
      record.functionTotal !== definitions.length)
  ) {
    throw new Error(
      `Incomplete Bun coverage identities. Where: ${record.file}. Saw summary totals without matching entities; wanted every line and function. Fix: regenerate the lane report.`,
    )
  }
  for (const [name, counts] of record.hits) {
    if (counts.length !== record.definitions.get(name)?.length) {
      throw new Error(
        `Ambiguous Bun coverage functions. Where: ${record.file}. Saw unmatched counts for ${name}; wanted one count per definition. Fix: regenerate the lane report.`,
      )
    }
  }
}

function readBunLcovFunctionSummary(
  record: BunLcovRecord,
): BunLcovFunctionSummary | undefined {
  if (
    record.definitions.size > 0 ||
    (record.functionTotal === undefined && record.functionCovered === undefined)
  ) {
    return undefined
  }
  if (
    record.functionTotal === undefined ||
    record.functionCovered === undefined ||
    record.functionCovered > record.functionTotal
  ) {
    throw new Error(
      `Invalid Bun function summary. Where: ${record.file}. Saw incomplete or inconsistent FNF/FNH counters; wanted covered functions within the total. Fix: regenerate the lane report.`,
    )
  }
  return { total: record.functionTotal, covered: record.functionCovered }
}

function mergeBunLcovFunctionSummary(
  record: BunLcovRecord,
  merged: BunLcovMergedRecord,
): void {
  const summary = readBunLcovFunctionSummary(record)
  if (!summary) {
    if (merged.summary && record.definitions.size > 0) {
      throw new Error(
        `Incompatible Bun function evidence. Where: ${record.file}. Saw summaries mixed with function identities; wanted one evidence format. Fix: use the same coverage reporter for every lane.`,
      )
    }
    return
  }
  if (
    merged.functions.size > 0 ||
    (merged.summary && merged.summary.total !== summary.total)
  ) {
    throw new Error(
      `Incompatible Bun function summaries. Where: ${record.file}. Saw mixed identities or different totals; wanted summary-only reports with equal totals. Fix: use the same source and coverage reporter for every lane.`,
    )
  }
  merged.summary = {
    total: summary.total,
    covered: Math.max(merged.summary?.covered ?? 0, summary.covered),
  }
}

function mergeBunLcovRecord(
  records: Map<string, BunLcovMergedRecord>,
  record: BunLcovRecord | undefined,
): void {
  if (!record) {
    return
  }
  validateBunLcovRecord(record)
  const merged = records.get(record.file) ?? {
    lines: new Map<number, number>(),
    functions: new Map<string, { name: string; hits: number }>(),
  }
  mergeBunLcovFunctionSummary(record, merged)
  for (const [line, hits] of record.lines) {
    merged.lines.set(
      line,
      addBunLcovHits(merged.lines.get(line) ?? 0, hits, record.file),
    )
  }
  for (const [name, entries] of record.definitions) {
    for (let index = 0; index < entries.length; index += 1) {
      const definition = entries[index]!
      const hits = record.hits.get(name)?.[index] ?? 0
      merged.functions.set(definition, {
        name,
        hits: addBunLcovHits(
          merged.functions.get(definition)?.hits ?? 0,
          hits,
          record.file,
        ),
      })
    }
  }
  records.set(record.file, merged)
}

function readBunLcovEntity(record: BunLcovRecord, line: string): void {
  if (line.startsWith('DA:')) {
    const { 0: number = '', 1: hits = '' } = line.slice(3).split(',')
    record.lines.set(
      bunLcovNumber(number, record.file),
      bunLcovNumber(hits, record.file),
    )
  } else if (line.startsWith('FN:')) {
    const definition = line.slice(3)
    const name = definition.replace(/^\d+,(?:\d+,)?/u, '')
    if (name === definition || name.length === 0) {
      throw new Error(
        `Invalid Bun function definition. Where: ${record.file}. Saw ${definition}; wanted a line and name. Fix: regenerate the lane report.`,
      )
    }
    const entries = record.definitions.get(name) ?? []
    entries.push(definition)
    record.definitions.set(name, entries)
  } else if (line.startsWith('FNDA:')) {
    const payload = line.slice(5)
    const comma = payload.indexOf(',')
    const name = payload.slice(comma + 1)
    const counts = record.hits.get(name) ?? []
    counts.push(bunLcovNumber(payload.slice(0, comma), record.file))
    record.hits.set(name, counts)
  } else if (line.startsWith('LF:')) {
    record.lineTotal = bunLcovNumber(line.slice(3), record.file)
  } else if (line.startsWith('FNF:')) {
    record.functionTotal = bunLcovNumber(line.slice(4), record.file)
  } else if (line.startsWith('FNH:')) {
    record.functionCovered = bunLcovNumber(line.slice(4), record.file)
  }
}

function mergedBunLcovFunctionSummary(
  record: BunLcovMergedRecord,
): BunLcovFunctionSummary {
  return (
    record.summary ?? {
      total: record.functions.size,
      covered: [...record.functions.values()].filter(entry => entry.hits > 0)
        .length,
    }
  )
}

export function mergeBunLcovReports(
  reports: readonly string[],
  repoRoot: string,
): string {
  const records = new Map<string, BunLcovMergedRecord>()
  for (const report of reports) {
    let record: BunLcovRecord | undefined
    const lines = report.split(/\r?\n/u)
    for (let index = 0, { length } = lines; index < length; index += 1) {
      const line = lines[index]!.trim()
      if (line.startsWith('SF:') || line === 'end_of_record') {
        mergeBunLcovRecord(records, record)
        record = line.startsWith('SF:')
          ? {
              file: normalizePath(
                path.resolve(repoRoot, normalizePath(line.slice(3))),
              ),
              lines: new Map(),
              definitions: new Map(),
              hits: new Map(),
            }
          : undefined
        continue
      }
      if (record) {
        readBunLcovEntity(record, line)
      }
    }
    mergeBunLcovRecord(records, record)
  }
  const output: string[] = []
  const orderedRecords = [...records].toSorted(([left], [right]) =>
    left.localeCompare(right),
  )
  for (let index = 0, { length } = orderedRecords; index < length; index += 1) {
    const { 0: file, 1: record } = orderedRecords[index]!
    output.push(`SF:${file}`)
    const functions = [...record.functions].toSorted(([left], [right]) =>
      left.localeCompare(right),
    )
    for (const [definition] of functions) {
      output.push(`FN:${definition}`)
    }
    for (const [, entry] of functions) {
      output.push(`FNDA:${entry.hits},${entry.name}`)
    }
    const orderedLines = [...record.lines].toSorted(
      ([left], [right]) => left - right,
    )
    for (
      let lineIndex = 0, { length: lineCount } = orderedLines;
      lineIndex < lineCount;
      lineIndex += 1
    ) {
      const { 0: line, 1: hits } = orderedLines[lineIndex]!
      output.push(`DA:${line},${hits}`)
    }
    const summary = mergedBunLcovFunctionSummary(record)
    output.push(
      `FNF:${summary.total}`,
      `FNH:${summary.covered}`,
      `LF:${record.lines.size}`,
      `LH:${[...record.lines.values()].filter(hits => hits > 0).length}`,
      'end_of_record',
    )
  }
  return output.length > 0 ? `${output.join('\n')}\n` : ''
}
