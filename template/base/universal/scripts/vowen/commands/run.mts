import process from 'node:process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { discoverEntryScripts } from '../entry-scripts/discovery.mts'
import { findMirrorTests } from '../test-runner/mirror-resolver.mts'
import { readCommandMetadata } from './metadata.mts'
import { runScopedToolUpdate } from '../update/scoped.mts'
import { REPO_ROOT } from '../paths.mts'
import { getScriptArgs } from '../process/script-output.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { CommandGroup } from './types.mts'
import type { ScriptMeta } from '../process/main/run.mts'

export function commandGroupTests(
  root: string,
  sources: readonly string[],
): string[] {
  const tests = new Set<string>()
  for (const entry of discoverEntryScripts({ repoRoot: root })) {
    if (
      !sources.some(
        source =>
          entry.file === `${source}.mts` || entry.file.startsWith(`${source}/`),
      )
    ) {
      continue
    }
    for (const filename of findMirrorTests(entry.file, root)) {
      if (isCommandMirror(entry.file, filename)) {
        tests.add(filename)
      }
    }
  }
  return [...tests].toSorted()
}

function isCommandMirror(source: string, filename: string): boolean {
  const sourcePath = normalizePath(source).replace(/\.[cm]?[jt]sx?$/u, '')
  const testPath = normalizePath(filename)
  const mirror = testPath
    .replace(/^test\/(keel|repo)\/[^/]+\//u, 'scripts/$1/')
    .replace(/\.(?:spec|test)\.[cm]?[jt]sx?$/u, '')
  return mirror !== testPath && mirror === sourcePath
}

export async function main(): Promise<number> {
  const positionals = getScriptArgs()
  if (positionals.length < 2) {
    throw new Error('Expected a command group and operation')
  }
  const { 0: domain, 1: operation } = positionals
  const commandArgs = positionals.slice(2)
  const metadata = readCommandMetadata(REPO_ROOT)
  const group = Object.entries(metadata.groups).find(
    ([name]) => name === domain,
  )?.[1]
  if (!group) {
    throw new Error(`Unknown command group: ${domain}`)
  }
  if (metadata.repository?.includes(domain!) && operation !== 'test') {
    return runRepositoryOperation(group, operation!, commandArgs)
  }
  if (operation === 'update') {
    if (commandArgs.length > 0) {
      throw new Error('Scoped command arguments are not supported for update')
    }
    return runScopedToolUpdate({
      packages: group.packages,
      externalTools: group.externalTools,
      actions: group.actions,
    })
  }
  if (operation === 'check') {
    return runRepositoryOperation(group, operation, commandArgs)
  }
  if (operation === 'test') {
    if (commandArgs.length > 0) {
      throw new Error('Scoped command arguments are not supported for test')
    }
    return runGroupTests(domain!, group)
  }
  if (domain === 'lockstep' && operation === 'fix') {
    return runLockstepRepair()
  }
  throw new Error(`Unsupported command operation: ${domain} ${operation}`)
}

async function runRepositoryOperation(
  group: CommandGroup,
  operation: string,
  commandArgs: readonly string[] = [],
): Promise<number> {
  if (!['fix', 'check', 'update'].includes(operation)) {
    throw new Error('Invalid repository operation')
  }
  const command = Object.entries(group.commands).find(
    ([name]) => name === operation,
  )?.[1]
  if (!command) {
    throw new Error('Missing repository command')
  }
  return (
    await spawn('pnpm', ['run', command, ...commandArgs], {
      cwd: REPO_ROOT,
      shell: isWin32(),
      stdio: 'inherit',
      throws: false,
    })
  ).code
}

async function runGroupTests(
  domain: string,
  group: CommandGroup,
): Promise<number> {
  const files = [
    ...new Set([
      ...commandGroupTests(REPO_ROOT, group.sources),
      ...(group.tests ?? []),
    ]),
  ]
  for (let i = 0, { length } = files; i < length; i += 1) {
    const filename = files[i]!
    if (!existsSync(path.join(REPO_ROOT, filename))) {
      throw new Error(
        `Required command test is missing: ${filename}; run keel:update`,
      )
    }
  }
  if (!files.length) {
    throw new Error(
      `No mirrored tests found for ${domain}; add tests for the command entries`,
    )
  }
  return (
    await spawn('pnpm', ['test', ...files], {
      cwd: REPO_ROOT,
      shell: isWin32(),
      stdio: 'inherit',
      throws: false,
    })
  ).code
}

async function runLockstepRepair(): Promise<number> {
  const filenames = [
    'scripts/vowen/lockstep/emit-schema.mts',
    'scripts/vowen/lockstep/emit-mirror-globs.mts',
    'scripts/vowen/lockstep.mts',
  ]
  for (let index = 0, { length } = filenames; index < length; index += 1) {
    const result = await spawn(process.execPath, [filenames[index]!], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
      throws: false,
    })
    if (result.code !== 0) {
      return result.code
    }
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe: 'runs a declared command group operation',
  help: 'Usage: pnpm run <group>:<operation>',
  json: 'result',
}
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
