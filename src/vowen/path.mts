import type { NonEmptyString } from '@optique/core/nonempty'
import type { ValueParser } from '@optique/core/valueparser'

export interface PathValueOptions {
  readonly type?: 'file' | 'directory' | 'any' | undefined
  readonly extensions?: readonly string[] | undefined
  readonly includeHidden?: boolean | undefined
  readonly metavar?: NonEmptyString | undefined
}

function defaultMetavar(type: 'file' | 'directory' | 'any'): NonEmptyString {
  return type === 'directory' ? 'DIR' : type === 'file' ? 'FILE' : 'PATH'
}

export function pathValue(
  options: PathValueOptions = {},
): ValueParser<'sync', string> {
  const type = options.type ?? 'any'
  const { extensions, includeHidden } = options
  return {
    mode: 'sync',
    metavar: options.metavar ?? defaultMetavar(type),
    placeholder: '',
    parse(input: string) {
      return { success: true, value: input }
    },
    format(value: string) {
      return value
    },
    *suggest(prefix: string) {
      yield {
        kind: 'file',
        type,
        pattern: prefix,
        ...(extensions ? { extensions } : {}),
        ...(includeHidden !== undefined ? { includeHidden } : {}),
      }
    },
  }
}
