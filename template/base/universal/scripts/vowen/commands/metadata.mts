import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parseJsonStrict } from '@fleet/lib-stable/json/parse'
import { COMMAND_GROUP_METADATA_PATH, COMMAND_OPERATIONS } from './types.mts'
import type { CommandGroup } from './types.mts'
import type { CommandMetadata } from './document.mts'
import {
  commandGroupActive,
  commandMemberConfig,
  validateRepoCommandGroup,
} from './config.mts'
import type { CommandMemberConfig } from './config.mts'
export type { CommandMetadata } from './document.mts'

function validateGroup(
  domain: string,
  group: CommandGroup,
  scripts: CommandMetadata['scripts'],
): void {
  if (
    !Array.isArray(group.sources) ||
    !Array.isArray(group.packages) ||
    !Array.isArray(group.externalTools)
  ) {
    throw new Error(`Command metadata has invalid inputs for ${domain}`)
  }
  for (const operation of COMMAND_OPERATIONS) {
    const name = group.commands?.[operation]
    if (
      typeof name !== 'string' ||
      !scripts[name] ||
      (scripts[name].body !== undefined &&
        typeof scripts[name].body !== 'string')
    ) {
      throw new Error(
        `Command metadata has no ${domain} ${operation} implementation`,
      )
    }
  }
}

function registerGroups(
  value: CommandMetadata,
  config: CommandMemberConfig,
): CommandMetadata {
  const groups = { ...value.groups }
  const scripts = { ...value.scripts }
  const repository: string[] = []
  const entries = Object.entries(config.scripts?.commandGroups ?? {})
  for (let index = 0, { length } = entries; index < length; index += 1) {
    const { 0: name, 1: group } = entries[index]!
    if (Object.hasOwn(groups, name)) {
      throw new Error(`Repository command group overrides keel group: ${name}`)
    }
    validateRepoCommandGroup(name, group)
    groups[name] = { ...group, sources: [], packages: [], externalTools: [] }
    repository.push(name)
    const commands = Object.entries(group.commands)
    for (
      let commandIndex = 0, { length: count } = commands;
      commandIndex < count;
      commandIndex += 1
    ) {
      const { 0: operation, 1: command } = commands[commandIndex]!
      if (Object.hasOwn(scripts, command)) {
        throw new Error(
          `Repository command conflicts with an existing operation: ${command}`,
        )
      }
      scripts[command] =
        operation === 'test'
          ? { body: `node scripts/vowen/commands/run.mts ${name} test` }
          : {}
    }
  }
  return { groups, scripts, repository }
}

function activateGroups(
  value: CommandMetadata,
  config: CommandMemberConfig,
): CommandMetadata {
  const groups = { ...value.groups }
  const scripts = { ...value.scripts }
  const inactive: string[] = []
  const inactiveGroups: string[] = []
  const entries = Object.entries(groups)
  for (let index = 0, { length } = entries; index < length; index += 1) {
    const { 0: name, 1: group } = entries[index]!
    if (!commandGroupActive(group, config)) {
      inactiveGroups.push(name)
      inactive.push(...Object.values(group.commands))
      delete groups[name]
    }
  }
  const activeCommands = new Set(
    Object.values(groups).flatMap(group => Object.values(group.commands)),
  )
  const inactiveCommands = inactive.filter(
    command => !activeCommands.has(command),
  )
  for (
    let index = 0, { length } = inactiveCommands;
    index < length;
    index += 1
  ) {
    delete scripts[inactiveCommands[index]!]
  }
  return {
    ...value,
    groups,
    scripts,
    inactiveGroups,
    inactive: inactiveCommands,
  }
}

export function readCommandMetadata(root: string): CommandMetadata {
  const filename = path.join(root, COMMAND_GROUP_METADATA_PATH)
  const value = parseJsonStrict<CommandMetadata>(readFileSync(filename, 'utf8'))
  if (
    !value?.groups ||
    !value.scripts ||
    Array.isArray(value.groups) ||
    Object.keys(value.groups).length === 0
  ) {
    throw new Error(
      `Command metadata is incomplete at ${filename}; run keel:update`,
    )
  }
  const entries = Object.entries(value.groups)
  for (let index = 0, { length } = entries; index < length; index += 1) {
    const { 0: domain, 1: group } = entries[index]!
    validateGroup(domain, group, value.scripts)
  }
  const config = commandMemberConfig(root)
  return activateGroups(registerGroups(value, config), config)
}

function sourceProblems(
  metadata: CommandMetadata,
  files: readonly string[],
): string[] {
  const problems: string[] = []
  for (let index = 0, { length } = files; index < length; index += 1) {
    const match = /^scripts\/vowen\/([^/]+)\/fix\.mts$/u.exec(files[index]!)
    if (
      match &&
      !Object.hasOwn(metadata.groups, match[1]!) &&
      !metadata.inactiveGroups?.includes(match[1]!)
    ) {
      problems.push(`Unregistered command group source: ${match[1]}`)
    }
  }
  return problems
}

function repositoryProblems(
  metadata: CommandMetadata,
  scripts: Readonly<Record<string, unknown>>,
): string[] {
  const problems: string[] = []
  for (const domain of metadata.repository ?? []) {
    const group = metadata.groups[domain]
    if (!group) {
      continue
    }
    const entries = Object.entries(group.commands)
    for (let index = 0, { length } = entries; index < length; index += 1) {
      const { 0: operation, 1: command } = entries[index]!
      if (
        operation !== 'test' &&
        typeof scripts[command] === 'string' &&
        scripts[command].includes(
          `scripts/vowen/commands/run.mts ${domain} ${operation}`,
        )
      ) {
        problems.push(`Recursive repository command: ${command}`)
      }
    }
  }
  return problems
}

function namingProblems(
  metadata: CommandMetadata,
  scripts: Readonly<Record<string, unknown>>,
): string[] {
  const problems: string[] = []
  const names = Object.keys(scripts)
  for (let index = 0, { length } = names; index < length; index += 1) {
    const name = names[index]!
    const match = /^([^:]+):fix$/u.exec(name)
    if (match && !Object.hasOwn(metadata.groups, match[1]!)) {
      problems.push(`Unregistered command group: ${match[1]}`)
    }
    if (name === 'green' || name === 'get-green' || name.endsWith(':green')) {
      problems.push(`Removed command remains: ${name}`)
    }
  }
  return problems
}

export function repairSurfaceProblems(root: string): string[] {
  const problems: string[] = []
  for (const kind of ['skills', 'commands']) {
    const directory = path.join(root, '.claude', kind, 'keel')
    if (!existsSync(directory)) {
      continue
    }
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const name = entry.name.replace(/\.md$/u, '')
      if (
        [
          'get-green',
          'green',
          'green-ci',
          'green-ci-local',
          'greening-ci',
          'greening-ci-local',
        ].includes(name)
      ) {
        problems.push(
          `Repair surface must route through fix: ${kind}/${entry.name}`,
        )
      }
    }
  }
  return problems
}

export function commandGroupProblems(
  metadata: CommandMetadata,
  scripts: Readonly<Record<string, unknown>>,
  options: { entryFiles?: readonly string[] | undefined } = {},
): string[] {
  const problems = [
    ...sourceProblems(metadata, options.entryFiles ?? []),
    ...repositoryProblems(metadata, scripts),
    ...namingProblems(metadata, scripts),
  ]
  for (const command of metadata.inactive ?? []) {
    if (Object.hasOwn(scripts, command)) {
      problems.push(`Inactive command remains: ${command}`)
    }
  }
  const entries = Object.entries(metadata.scripts)
  for (let index = 0, { length } = entries; index < length; index += 1) {
    const {
      0: name,
      1: { body },
    } = entries[index]!
    if (
      typeof scripts[name] !== 'string' ||
      !scripts[name] ||
      (body !== undefined && scripts[name] !== body)
    ) {
      problems.push(`${name}: expected ${body}`)
    }
  }
  return problems
}
