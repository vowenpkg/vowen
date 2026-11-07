#!/usr/bin/env node
import { serve } from '../src/vowen/mcp/server.mjs'
import constructs from '../vendor/optique/dist/constructs.cjs'
import primitives from '../vendor/optique/dist/primitives.cjs'
import modifiers from '../vendor/optique/dist/modifiers.cjs'
import values from '../vendor/optique/dist/valueparser.cjs'
import facade from '../vendor/optique/dist/facade.cjs'

const parser = constructs.object({
  home: modifiers.optional(primitives.option('--home', values.string())),
})
try {
  const args = process.argv.slice(2)
  if (
    !args.includes('--help') &&
    !args.includes('-h') &&
    args.length > 0 &&
    (args.length !== 2 || args[0] !== '--home' || !args[1])
  ) {
    throw new Error('Usage: vowen-mcp [--home <private-vowen-directory>]')
  }
  const options = facade.runParserSync(parser, 'vowen-mcp', args, {
    help: { option: { names: ['-h', '--help'] }, onShow: () => null },
    brief: 'Run Vowen Model Context Protocol server.',
  })
  if (options) {
    await serve({ home: options.home })
  }
} catch (error) {
  console.error('Vowen MCP: ' + error.message)
  process.exitCode = 1
}
