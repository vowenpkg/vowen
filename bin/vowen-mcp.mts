#!/usr/bin/env node
import { serve } from '../src/vowen/mcp/server.mts'
import * as constructs from '@optique/core/constructs'
import * as primitives from '@optique/core/primitives'
import * as modifiers from '@optique/core/modifiers'
import * as values from '@optique/core/valueparser'
import * as facade from '@optique/core/facade'

const parser = constructs.object({
  home: modifiers.optional(primitives.option('--home', values.string())),
})
void (async () => {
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
})()
