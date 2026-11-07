import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '@fleet/lib-stable/json/format'
import type { CommandGroup } from './types.mts'

export interface CommandMetadata {
  readonly groups: Readonly<Record<string, CommandGroup>>
  readonly inactiveGroups?: readonly string[] | undefined
  readonly inactive?: readonly string[] | undefined
  readonly repository?: readonly string[] | undefined
  readonly scripts: Readonly<
    Record<string, { readonly body?: string | undefined }>
  >
}

export function serializeCommandMetadata(value: CommandMetadata): string {
  return stringifyWithFormatting({ ...value }, getDefaultFormatting())
}
