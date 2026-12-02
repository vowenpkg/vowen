#!/usr/bin/env node

import { copyFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { parseSync } from 'rolldown/utils'

import { moduleRequests } from './check/vowen-actions-are-dependency-free.mts'
import { getScriptLogger } from './process/script-output.mts'
import { REPO_ROOT } from './paths.mts'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'
import type { ScriptMeta } from './process/main/run.mts'

const logger = getScriptLogger()
const CACHE_ENTRYPOINTS = ['cache/restore.mts', 'cache/save.mts'] as const
const ACTION_DIRECTORIES = [
  '.github/actions/vowen/cache-pnpm-store',
  '.github/actions/vowen/expose-actions-runtime',
] as const
const ACTION_TEMPLATE_ROOT = 'template/base/universal'
const CACHE_TEST_ROOT = 'test/.vowen/scripts/cache'

export function collectCacheRuntimeFiles(sourceRoot: string): string[] {
  const vowenRoot = path.join(sourceRoot, '.vowen')
  const pending = CACHE_ENTRYPOINTS.map(file => path.join('scripts', file))
  const found = new Set<string>()
  while (pending.length) {
    const relative = pending.pop()!
    if (found.has(relative)) continue
    const absolute = path.join(vowenRoot, relative)
    const parsed = parseSync(absolute, readFileSync(absolute, 'utf8'))
    if (parsed.errors.length)
      throw new Error(`${relative}: source does not parse`)
    found.add(relative)
    // runMain has a guarded heavy-job dynamic import that cannot be reached by
    // these cache entrypoints; follow only the eager module graph we ship.
    for (const request of moduleRequests(parsed.program, {
      includeDynamic: false,
    })) {
      if (!request.startsWith('.')) continue
      const dependency = path.resolve(path.dirname(absolute), request)
      const dependencyRelative = path.relative(vowenRoot, dependency)
      if (
        dependencyRelative.startsWith('..') ||
        path.isAbsolute(dependencyRelative)
      ) {
        throw new Error(
          `${relative}: import ${JSON.stringify(request)} escapes .vowen`,
        )
      }
      pending.push(dependencyRelative)
    }
  }
  return [...found].toSorted()
}

function directoryFiles(root: string, directory: string): string[] {
  const absolute = path.join(root, directory)
  return readdirSync(absolute, { withFileTypes: true }).flatMap(entry => {
    const relative = path.join(directory, entry.name)
    return entry.isDirectory() ? directoryFiles(root, relative) : [relative]
  })
}

export function cacheActionCopyPlan(sourceRoot: string): string[] {
  return [
    ...ACTION_DIRECTORIES.flatMap(directory =>
      directoryFiles(
        sourceRoot,
        path.join(ACTION_TEMPLATE_ROOT, directory),
      ).map(file => path.relative(ACTION_TEMPLATE_ROOT, file)),
    ),
    ...collectCacheRuntimeFiles(sourceRoot).map(file =>
      path.join('.vowen', file),
    ),
    ...directoryFiles(sourceRoot, CACHE_TEST_ROOT),
  ].toSorted()
}

export function copyCacheAction(
  sourceRoot: string,
  destinationRoot: string,
  copy = copyFileSync,
): string[] {
  const files = cacheActionCopyPlan(sourceRoot)
  for (const file of files) {
    const destination = path.join(destinationRoot, file)
    mkdirSync(path.dirname(destination), { recursive: true })
    const source = file.startsWith('.github/actions/vowen/')
      ? path.join(sourceRoot, ACTION_TEMPLATE_ROOT, file)
      : path.join(sourceRoot, file)
    copy(source, destination)
  }
  return files
}

function main(argv = process.argv.slice(2)): void {
  const targetIndex = argv.indexOf('--to')
  const target = targetIndex >= 0 ? argv[targetIndex + 1] : undefined
  if (!target || target.startsWith('--')) {
    logger.error('Usage: node .vowen/scripts/copy-cache-action.mts --to <repo>')
    process.exitCode = 2
    return
  }
  const files = copyCacheAction(REPO_ROOT, path.resolve(target))
  logger.log(
    `Copied ${files.length} first-party cache action files to ${target}.`,
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'copies the generated zero-dependency cache actions and their runtime into a repository',
  help: 'Usage: node .vowen/scripts/copy-cache-action.mts --to <repo>\n\nCopies Vowen cache action templates and only the local MTS modules they import. It does not initialize submodules or install packages.',
  json: 'result',
}

if (isMainModule(import.meta.url)) runMain(() => main(), SCRIPT_META)
