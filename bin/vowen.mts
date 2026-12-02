#!/usr/bin/env node
import { main } from '../src/vowen/cli.mts'

void (async () => {
  try {
    await main()
  } catch (error) {
    console.error(`Vowen: ${error.message}`)
    process.exitCode = 1
  }
})()
