import constructs from '../optique/dist/constructs.cjs'
import primitives from '../optique/dist/primitives.cjs'
import modifiers from '../optique/dist/modifiers.cjs'
import values from '../optique/dist/valueparser.cjs'
import facade from '../optique/dist/facade.cjs'
import messages from '../optique/dist/message.cjs'

const { object, or } = constructs
const { command, constant, flag, option } = primitives
const { multiple, optional, withDefault } = modifiers
const { string } = values
const { message } = messages
export const HELP_REQUESTED = Symbol('help-requested')

const common = () => ({
  target: optional(option('--target', string())),
  dir: optional(option('--dir', string())),
  json: withDefault(flag('--json'), false),
})

const audit = command(
  'audit',
  object({
    command: constant('audit'),
    ...common(),
    coverage: withDefault(flag('--coverage'), false),
    gaps: withDefault(flag('--gaps'), false),
    surface: optional(option('--surface', string())),
  }),
  { description: message`Find call sites where primordials apply.` },
)

const mod = command(
  'mod',
  object({
    command: constant('mod'),
    ...common(),
    apply: withDefault(flag('--apply'), false),
    diff: withDefault(flag('--diff'), false),
    includeGuessed: withDefault(flag('--include-guessed'), false),
    noValidate: withDefault(flag('--no-validate'), false),
    surface: optional(option('--surface', string())),
  }),
  { description: message`Rewrite call sites to use primordials.` },
)

const lint = command(
  'lint',
  object({
    command: constant('lint'),
    ...common(),
    primordialSources: multiple(option('--primordials-source', string())),
  }),
  { description: message`Check primordials style rules.` },
)

export const parser = or(
  object({
    command: constant(undefined),
    target: optional(option('--target', string())),
    json: withDefault(flag('--json'), false),
    describe: withDefault(flag('--describe'), false),
  }),
  audit,
  mod,
  lint,
)

export function parseArgs({ args }) {
  return facade.runParserSync(parser, 'prim', args, {
    help: { option: { names: ['-h', '--help'] }, onShow: () => HELP_REQUESTED },
    onError: () => {
      throw new Error('Invalid primordial command or options')
    },
  })
}
