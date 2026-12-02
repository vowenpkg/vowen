#!/usr/bin/env node
import { serveDaemon } from '../src/vowen/daemon.mts'

void (async () => {
  try {
    const args = process.argv.slice(2)
    let home
    if (args.length === 2 && args[0] === '--home' && args[1]) {
      home = args[1]
    } else if (args.length !== 0) {
      throw new Error('Usage: vowen-daemon [--home <private-vowen-directory>]')
    }
    await serveDaemon(home)
  } catch (error) {
    console.error('Vowen daemon: ' + error.message)
    process.exitCode = 1
  }
})()
