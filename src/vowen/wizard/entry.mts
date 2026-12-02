import { writeFileSync } from 'node:fs'
import { runSetup } from './app.mts'
import { parseSelection } from './selection.mts'

const current = parseSelection(process.argv[2])
runSetup(current).then(
  result => {
    writeFileSync(3, JSON.stringify(result))
  },
  error => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  },
)
