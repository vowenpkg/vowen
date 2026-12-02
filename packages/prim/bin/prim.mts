#!/usr/bin/env node
import { runCli } from '../src/cli.mts'

void (async () => {
  try {
    await runCli(process.argv.slice(2))
  } catch (error) {
    console.error(
      'Vowen primordials: ' +
        (error instanceof Error ? error.message : String(error)),
    )
    process.exitCode = 1
  }
})()
