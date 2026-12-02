#!/usr/bin/env node

import { builtinModules } from 'node:module'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { parseSync } from 'rolldown/utils'
import { parseDocument } from 'yaml'

import { getScriptLogger } from '../process/script-output.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()
const BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map(name => `node:${name}`),
])

type AstNode = Record<string, unknown>

function childNodes(value: unknown): AstNode[] {
  if (!value || typeof value !== 'object') {
    return []
  }
  if (Array.isArray(value)) {
    return value.flatMap(childNodes)
  }
  const node = value as AstNode
  return [node, ...Object.values(node).flatMap(childNodes)]
}

export function moduleRequests(
  program: unknown,
  options: { includeDynamic?: boolean | undefined } = {},
): string[] {
  const requests: string[] = []
  for (const node of childNodes(program)) {
    if (
      node['type'] === 'ImportDeclaration' ||
      node['type'] === 'ExportNamedDeclaration' ||
      node['type'] === 'ExportAllDeclaration' ||
      (options.includeDynamic !== false && node['type'] === 'ImportExpression')
    ) {
      const source = node['source'] as AstNode | undefined
      if (typeof source?.['value'] === 'string') {
        requests.push(source['value'])
      }
    }
    if (node['type'] === 'CallExpression') {
      const callee = node['callee'] as AstNode | undefined
      if (callee?.['type'] !== 'Identifier' || callee['name'] !== 'require') {
        continue
      }
      const args = node['arguments'] as unknown[] | undefined
      const request = args?.[0] as AstNode | undefined
      if (typeof request?.['value'] === 'string') {
        requests.push(request['value'])
      } else {
        requests.push('<non-literal require>')
      }
    }
  }
  return requests
}

export function actionSourceProblems(file: string, source: string): string[] {
  const parsed = parseSync(file, source)
  if (parsed.errors.length) {
    return [`${file}: action source does not parse`]
  }
  return moduleRequests(parsed.program)
    .filter(request => {
      if (request.startsWith('.') || request.startsWith('/')) {
        return false
      }
      return !BUILTINS.has(request)
    })
    .map(
      request =>
        `${file}: external module ${JSON.stringify(request)} is not allowed`,
    )
}

export function actionManifestProblems(file: string, source: string): string[] {
  const document = parseDocument(source, { uniqueKeys: true })
  if (document.errors.length) {
    return [`${file}: action manifest is invalid YAML`]
  }
  const references = actionReferences(document.toJS())
  return references.flatMap(ref =>
    ref.startsWith('./.github/actions/vowen/')
      ? []
      : [`${file}: external action ${JSON.stringify(ref)} is not allowed`],
  )
}

function actionReferences(value: unknown): string[] {
  if (!value || typeof value !== 'object') {
    return []
  }
  if (Array.isArray(value)) {
    return value.flatMap(actionReferences)
  }
  return Object.entries(value).flatMap(([key, entry]) =>
    key === 'uses' && typeof entry === 'string'
      ? [entry]
      : actionReferences(entry),
  )
}

export function actionPackageProblems(file: string, source: string): string[] {
  let manifest: Record<string, unknown>
  try {
    manifest = JSON.parse(source) as Record<string, unknown>
  } catch {
    return [`${file}: action package manifest is not valid JSON`]
  }
  return ['dependencies', 'optionalDependencies', 'peerDependencies'].flatMap(
    name => {
      const dependencies = manifest[name]
      return dependencies &&
        typeof dependencies === 'object' &&
        Object.keys(dependencies).length
        ? [`${file}: ${name} must be empty for a dependency-free action`]
        : []
    },
  )
}

function filesBelow(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name)
    return entry.isDirectory() ? filesBelow(file) : [file]
  })
}

export function checkVowenActionDependencies(root = REPO_ROOT): string[] {
  const actionRoot = path.join(
    root,
    'template/base/universal/.github/actions/vowen',
  )
  const findings: string[] = []
  for (const file of filesBelow(actionRoot)) {
    const source = readFileSync(file, 'utf8')
    if (
      path.basename(file) === 'action.yml' ||
      path.basename(file) === 'action.yaml'
    ) {
      findings.push(
        ...actionManifestProblems(path.relative(root, file), source),
      )
    } else if (path.basename(file) === 'package.json') {
      findings.push(...actionPackageProblems(path.relative(root, file), source))
    } else if (/\.(?:cjs|js|mjs|cts|mts)$/.test(file)) {
      findings.push(...actionSourceProblems(path.relative(root, file), source))
    }
  }
  return findings
}

export function main(): void {
  const findings = checkVowenActionDependencies()
  if (findings.length) {
    for (const finding of findings) {
      logger.error(finding)
    }
    process.exitCode = 1
    return
  }
  logger.log('Vowen actions use only local actions and Node.js built-ins.')
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks Vowen action templates for external action and package dependencies',
  help: 'Usage: node .vowen/scripts/check/vowen-actions-are-dependency-free.mts\n\nVowen actions may use local Vowen actions, relative modules, and Node.js built-ins. External actions and runtime packages are rejected.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
