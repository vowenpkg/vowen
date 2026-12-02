import * as constructs from '@optique/core/constructs'
import * as primitives from '@optique/core/primitives'
import * as modifiers from '@optique/core/modifiers'
import * as values from '@optique/core/valueparser'
import * as facade from '@optique/core/facade'

import { pathValue } from '../../src/vowen/path.mts'

export const { object, or } = constructs
export const { argument, command, constant, flag, option } = primitives
export const { multiple, optional, withDefault } = modifiers
export const { integer, string } = values
export { pathValue }

export function parse(parser, name, args = process.argv.slice(2)) {
  return facade.runParserSync(parser, name, args, {
    help: {
      option: { names: ['-h', '--help'] },
      onShow: () => process.exit(0),
    },
    completion: {
      option: true,
      onShow: () => process.exit(0),
    },
  })
}
