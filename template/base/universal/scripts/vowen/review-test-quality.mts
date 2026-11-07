#!/usr/bin/env node
import { getScriptArgs } from './process/script-output.mts'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import process from 'node:process'
import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '@fleet/lib-stable/json/format'
import { getScriptLogger } from './process/script-output.mts'
import { parseSync } from 'rolldown/utils'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'
import type { ScriptMeta } from './process/main/run.mts'

const logger = getScriptLogger()

export type Node = Record<string, unknown>
export interface TestCandidate {
  file: string
  title: string
  offset: number
  fingerprint: string
}
export type QualityReport = {
  tests: TestCandidate[]
  duplicateCandidates: TestCandidate[][]
  stableImports: Array<{ file: string; source: string }>
  errors: Array<{ file: string; message: string }>
}

export function asNode(value: unknown): Node | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Node)
    : undefined
}

export function visit(value: unknown, callback: (node: Node) => void): void {
  const node = asNode(value)
  if (!node) {
    return
  }
  callback(node)
  const children = Object.values(node)
  for (let index = 0, { length } = children; index < length; index += 1) {
    const child = children[index]
    if (Array.isArray(child)) {
      for (const item of child) {
        visit(item, callback)
      }
    } else if (asNode(child)) {
      visit(child, callback)
    }
  }
}

export function normalizeSyntax(value: unknown): unknown {
  if (typeof value === 'bigint') {
    return { bigint: value.toString() }
  }
  if (Array.isArray(value)) {
    return value.map(normalizeSyntax)
  }
  const node = asNode(value)
  if (!node) {
    return value
  }
  return Object.fromEntries(
    Object.entries(node)
      .filter(
        ([key]) =>
          !['start', 'end', 'loc', 'range', 'raw', 'comments'].includes(key),
      )
      .map(([key, child]) => [key, normalizeSyntax(child)]),
  )
}

export function calleeRoot(value: unknown): string | undefined {
  const node = asNode(value)
  if (!node) {
    return undefined
  }
  if (node['type'] === 'Identifier') {
    return String(node['name'])
  }
  if (node['type'] === 'MemberExpression') {
    return calleeRoot(node['object'])
  }
  if (node['type'] === 'CallExpression') {
    return calleeRoot(node['callee'])
  }
  return undefined
}

export function reviewTestSources(
  sources: Array<{ file: string; content: string }>,
): QualityReport {
  const report: QualityReport = {
    tests: [],
    duplicateCandidates: [],
    stableImports: [],
    errors: [],
  }
  for (const { file, content } of sources) {
    const parsed = parseSync(file, content)
    if (parsed.errors.length) {
      report.errors.push({
        file,
        message:
          'Source parsing failed. Fix syntax before reviewing this file.',
      })
      continue
    }
    const testNames = new Set(['it', 'test'])
    visit(parsed.program, node => {
      if (node['type'] !== 'ImportDeclaration') {
        return
      }
      const source = asNode(node['source'])?.['value']
      if (typeof source !== 'string') {
        return
      }
      if (source.split('/').some(part => part.endsWith('-stable'))) {
        report.stableImports.push({ file, source })
      }
      if (source !== 'vitest' || !Array.isArray(node['specifiers'])) {
        return
      }
      for (const specifier of node['specifiers']) {
        const entry = asNode(specifier)
        const imported = asNode(entry?.['imported'])?.['name']
        const local = asNode(entry?.['local'])?.['name']
        if (
          (imported === 'it' || imported === 'test') &&
          typeof local === 'string'
        ) {
          testNames.add(local)
        }
      }
    })
    visit(parsed.program, node => {
      if (
        node['type'] !== 'CallExpression' ||
        !testNames.has(calleeRoot(node['callee']) ?? '')
      ) {
        return
      }
      const args = node['arguments']
      if (!Array.isArray(args)) {
        return
      }
      const title = asNode(args[0])?.['value']
      const callback = asNode(args.at(-1))
      if (
        typeof title !== 'string' ||
        !callback ||
        !['ArrowFunctionExpression', 'FunctionExpression'].includes(
          String(callback['type']),
        )
      ) {
        return
      }
      const fingerprint = crypto
        .createHash('sha256')
        .update(JSON.stringify(normalizeSyntax(callback)))
        .digest('hex')
      report.tests.push({
        file,
        title,
        offset: Number(node['start']),
        fingerprint,
      })
    })
  }
  const groups = new Map<string, TestCandidate[]>()
  for (const candidate of report.tests) {
    const group = groups.get(candidate.fingerprint) ?? []
    group.push(candidate)
    groups.set(candidate.fingerprint, group)
  }
  report.duplicateCandidates = [...groups.values()].filter(
    group => group.length > 1,
  )
  return report
}

export function main(): void {
  const files = [...new Set(getScriptArgs())]
  if (!files.length || files.some(file => file.startsWith('-'))) {
    throw new Error(
      'No valid test files selected. Where: command arguments. Expected explicit source paths. Fix: pass one or more test files.',
    )
  }
  const report = reviewTestSources(
    files.map(file => ({
      __proto__: null,
      file,
      content: readFileSync(file, 'utf8'),
    })),
  )
  logger.log(stringifyWithFormatting(report, getDefaultFormatting()).trimEnd())
  if (report.errors.length) {
    process.exitCode = 1
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'reports parser-based duplicate test candidates and stable imports for manual review',
  help: 'Usage: node scripts/vowen/review-test-quality.mts <test-file> [test-file...]\nReads each selected file once and writes JSON. No files are changed. Parse errors fail the command.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
