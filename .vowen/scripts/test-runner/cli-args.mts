/**
 * @file CLI argument parsing for the vowen test runner
 *   (.vowen/scripts/test.mts): the `--lane` speed selector and the
 *   `--shard=<index>/<count>` partition flag. Pure — takes argv, returns parsed
 *   values, throws on malformed input.
 */

// Test LANES — a SPEED category orthogonal to scope. `--lane fast|mid|slow`
// runs that lane (membership from `vitest.lanes` in the settings file); bare
// `pnpm test` defaults to the fast lane. See .config/repo/vitest.config.mts.
export const VALID_LANES: ReadonlySet<string> = new Set(['fast', 'mid', 'slow'])

// Pull the `--lane <value>` / `--lane=<value>` flag out of argv and return the
// rest, so the scope/shard parsers never mistake the lane value for a file.
export function extractLane(argv: readonly string[]): {
  lane: string | undefined
  rest: string[]
} {
  const rest: string[] = []
  let lane: string | undefined
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const arg = argv[i]!
    let value: string | undefined
    if (arg === '--lane') {
      i += 1
      value = argv[i]
    } else if (arg.startsWith('--lane=')) {
      value = arg.slice('--lane='.length)
    } else {
      rest.push(arg)
      continue
    }
    if (!value || !VALID_LANES.has(value)) {
      throw new Error(
        'Invalid --lane value.\n' +
          '  Where: .vowen/scripts/test.mts CLI argument parsing.\n' +
          `  Saw: ${value ?? '(missing value)'}; wanted one of fast | mid | slow.\n` +
          '  Fix: pass --lane fast (the bare `pnpm test` default), --lane mid, or --lane slow.',
      )
    }
    lane = value
  }
  return { lane, rest }
}

export interface ParsedTestRunnerArgs {
  files: string[]
  passthroughArgs: string[]
  shard: string | undefined
}

function isCpuProfileFlag(value: string | undefined): boolean {
  return (
    value === '--cpu-prof' ||
    Boolean(value?.startsWith('--cpu-prof-dir=') && value.slice(15).trim())
  )
}

function validateDiagnosticValue(
  flag: string,
  value: string | undefined,
): string {
  const valid =
    flag === '--maxWorkers'
      ? /^[1-9]\d*$/.test(value ?? '') && Number.isSafeInteger(Number(value))
      : flag === '--execArgv'
        ? isCpuProfileFlag(value)
        : flag === '--sequence.seed'
          ? /^-?\d+$/.test(value ?? '') && Number.isSafeInteger(Number(value))
          : flag === '--sequence.shuffle'
            ? value === 'false' || value === 'true'
            : Boolean(value?.trim()) && !value!.startsWith('-')
  if (!valid) {
    throw new Error(
      `Invalid ${flag} value.\n` +
        'Where: .vowen/scripts/test.mts CLI argument parsing.\n' +
        `Saw: ${value ?? '(missing value)'}; wanted a diagnostic value, positive worker count, or CPU profiling flag.\n` +
        `Fix: supply a valid value for ${flag}.`,
    )
  }
  return value!
}

function extractDiagnostics(argv: readonly string[]): {
  passthroughArgs: string[]
  rest: string[]
} {
  const passthroughArgs: string[] = []
  const rest: string[] = []
  const flags = new Set([
    '--execArgv',
    '--maxWorkers',
    '--outputFile',
    '--reporter',
    '--sequence.seed',
    '--sequence.shuffle',
  ])
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!
    const equals = arg.indexOf('=')
    const flag = equals === -1 ? arg : arg.slice(0, equals)
    if (!flags.has(flag)) {
      rest.push(arg)
      continue
    }
    let value = equals === -1 ? undefined : arg.slice(equals + 1)
    if (equals === -1) {
      const next = argv[index + 1]
      if (
        flag === '--sequence.shuffle' &&
        next !== 'true' &&
        next !== 'false'
      ) {
        value = 'true'
      } else {
        index += 1
        value = next
      }
    }
    passthroughArgs.push(`${flag}=${validateDiagnosticValue(flag, value)}`)
  }
  return { passthroughArgs, rest }
}

export function parseTestRunnerArgs(
  argv: readonly string[],
): ParsedTestRunnerArgs {
  const { passthroughArgs, rest } = extractDiagnostics(argv)
  const files: string[] = []
  let shard: string | undefined

  for (let i = 0, { length } = rest; i < length; i += 1) {
    const arg = rest[i]!
    let candidate: string | undefined
    if (arg === '--shard') {
      i += 1
      candidate = rest[i]
    } else if (arg.startsWith('--shard=')) {
      candidate = arg.slice('--shard='.length)
    } else if (!arg.startsWith('-')) {
      files.push(arg)
      continue
    } else {
      continue
    }

    const match = /^(?<index>[1-9]\d*)\/(?<count>[1-9]\d*)$/.exec(
      candidate ?? '',
    )
    if (
      !match?.groups ||
      Number(match.groups['index']) > Number(match.groups['count']) ||
      shard !== undefined
    ) {
      throw new Error(
        'Invalid test shard argument.\n' +
          'Where: .vowen/scripts/test.mts CLI argument parsing.\n' +
          `Saw: ${candidate ?? '(missing value)'}; wanted one --shard=<index>/<count> with 1 <= index <= count.\n` +
          'Fix: pass a single shard such as --shard=1/4 alongside --all.',
      )
    }
    shard = candidate
  }

  return { files, passthroughArgs, shard }
}
