export const COMMAND_GROUP_METADATA_PATH =
  '.config/vowen/command-groups.generated.json'
export const COMMAND_OPERATIONS = ['check', 'fix', 'test', 'update'] as const
export type CommandOperation = (typeof COMMAND_OPERATIONS)[number]
export interface CommandGroup {
  readonly commands: Readonly<Record<CommandOperation, string>>
  readonly sources: readonly string[]
  readonly packages: readonly string[]
  readonly externalTools: readonly string[]
  readonly tests?: readonly string[] | undefined
  readonly requires?: readonly string[] | undefined
  readonly actions?: boolean | undefined
}
export type CommandDomain =
  | 'build'
  | 'check'
  | 'ci'
  | 'cover'
  | 'format'
  | 'lint'
  | 'lockstep'
  | 'test'
  | 'types'
export type CommandGroups = Readonly<Record<CommandDomain, CommandGroup>>
