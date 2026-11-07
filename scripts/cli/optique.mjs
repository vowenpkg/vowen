import constructs from '../../vendor/optique/dist/constructs.cjs'
import primitives from '../../vendor/optique/dist/primitives.cjs'
import modifiers from '../../vendor/optique/dist/modifiers.cjs'
import values from '../../vendor/optique/dist/valueparser.cjs'
import facade from '../../vendor/optique/dist/facade.cjs'

export const { object, or } = constructs
export const { argument, command, constant, flag, option } = primitives
export const { multiple, optional, withDefault } = modifiers
export const { integer, string } = values

export function parse(parser, name, args = process.argv.slice(2)) {
  return facade.runParserSync(parser, name, args, {
    help: {
      option: { names: ['-h', '--help'] },
      onShow: () => process.exit(0),
    },
  })
}
