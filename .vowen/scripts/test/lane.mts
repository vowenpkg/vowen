import { parseArgs } from 'node:util'

import type { TestLane } from '../constants/test-budget.mts'

export function parseTestLane(argv: string[]): TestLane {
  const { positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
  })
  const lane = positionals[0]
  if (
    positionals.length !== 1 ||
    (lane !== 'fast' && lane !== 'mid' && lane !== 'slow')
  ) {
    throw new Error(
      `Gate lane is invalid.\nWhere: command arguments.\nSaw: ${JSON.stringify(positionals)}; wanted exactly fast, mid, or slow.\nFix: rerun the command with one lane.`,
    )
  }
  return lane
}
