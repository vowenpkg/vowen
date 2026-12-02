import { writeFileSync } from 'node:fs'
import { runSetup } from './app.mts'
import { parseSelection } from './selection.mts'
const current = parseSelection(process.argv[2])
writeFileSync(3, JSON.stringify(await runSetup(current)))
