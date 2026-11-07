import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parseJsonStrict } from '@fleet/lib-stable/json/parse'
import { findKeelConfig } from '../paths.mts'
import { COMMAND_OPERATIONS } from './types.mts'
import type { CommandGroup } from './types.mts'
import type { CommandMetadata } from './document.mts'

export interface CommandMemberConfig {
  capabilities?: Record<string, readonly string[]> | undefined
  scripts?:
    | {
        commandGroups?: CommandMetadata['groups'] | undefined
      }
    | undefined
}

export function commandMemberConfig(root: string): CommandMemberConfig {
  const found = findKeelConfig(root)
  return found
    ? parseJsonStrict<CommandMemberConfig>(readFileSync(found.path, 'utf8'))
    : {}
}

export function commandGroupActive(
  group: CommandGroup,
  config: CommandMemberConfig,
): boolean {
  return (group.requires ?? []).every(
    capability => (config.capabilities?.[capability]?.length ?? 0) > 0,
  )
}

export function validateRepoCommandGroup(
  name: string,
  group: CommandGroup,
): void {
  if (
    !/^[a-z][a-z0-9-]*$/u.test(name) ||
    !group ||
    !group.commands ||
    !Array.isArray(group.tests) ||
    !group.tests.length
  ) {
    throw new Error(`Invalid repository command group: ${name}`)
  }
  for (const operation of COMMAND_OPERATIONS) {
    if (!/^[a-z][a-z0-9:-]*$/u.test(group.commands[operation] ?? '')) {
      throw new Error(`Missing ${name} ${operation} command`)
    }
  }
  for (const filename of group.tests) {
    if (!isCommandTestPath(filename)) {
      throw new Error(`Invalid ${name} test path: ${filename}`)
    }
  }
  if (
    group.requires &&
    (!Array.isArray(group.requires) ||
      group.requires.some(
        capability => !['cargo', 'cpp', 'go', 'swift'].includes(capability),
      ))
  ) {
    throw new Error(`Invalid ${name} capability requirement`)
  }
}

function isCommandTestPath(filename: unknown): boolean {
  return (
    typeof filename === 'string' &&
    filename.startsWith('test/') &&
    path.posix.normalize(filename) === filename &&
    !filename.includes('..') &&
    !filename.includes('\\') &&
    /\.(?:spec|test)\.[cm]?[jt]sx?$/u.test(filename)
  )
}
