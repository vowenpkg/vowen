#!/usr/bin/env node
import { runBomCli } from '../src/cli.mts'

runBomCli(process.argv.slice(2)).then(
  code => {
    process.exitCode = code
  },
  error => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  },
)
