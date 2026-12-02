import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

export type CiOutputLevel = 'errors' | 'info' | 'verbose' | 'warnings'

export interface CiOutputOptions {
  readonly logLevel?: CiOutputLevel | undefined
}

export const CI_OUTPUT_LEVELS: readonly CiOutputLevel[] = [
  'errors',
  'warnings',
  'info',
  'verbose',
]

export function classifyCiOutputLine(line: string): CiOutputLevel | undefined {
  const plain = line.replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, '')
  const lower = plain.toLowerCase()
  const qualityLine =
    lower.includes('lint') ||
    lower.includes('oxlint') ||
    lower.includes('oxfmt') ||
    lower.includes('format')

  if (
    qualityLine &&
    (lower.includes('failed') ||
      lower.includes('failure') ||
      plain.includes('✖') ||
      plain.includes('×'))
  ) {
    return 'warnings'
  }
  if (
    plain.includes('::error') ||
    lower.includes('critical') ||
    lower.includes('fatal') ||
    lower.includes('error:') ||
    lower.includes('error ts') ||
    lower.includes('exception') ||
    lower.includes('assertionerror') ||
    lower.includes('err_pnpm') ||
    lower.includes('npm err!')
  ) {
    return 'errors'
  }
  if (
    plain.includes('::warning') ||
    plain.includes('⚠') ||
    lower.includes(' warning') ||
    lower.startsWith('warn:') ||
    lower.startsWith('warning:')
  ) {
    return 'warnings'
  }
  if (
    plain.includes('::debug') ||
    lower.startsWith('debug ') ||
    lower.startsWith('trace ')
  ) {
    return 'verbose'
  }
  if (
    lower.includes('::notice') ||
    plain.includes('ⓘ') ||
    plain.includes('ℹ') ||
    lower.startsWith('info ') ||
    lower.startsWith('[log]') ||
    lower.startsWith('[success]')
  ) {
    return 'info'
  }
  if (
    lower.includes('failed') ||
    lower.includes('failure') ||
    plain.includes('✖') ||
    plain.includes('×')
  ) {
    return 'errors'
  }
  return undefined
}

export function filterCiOutput(
  output: string,
  options: CiOutputOptions = {},
): { readonly lines: string[]; readonly hidden: number } {
  const lines: string[] = []
  let hidden = 0
  const logLevel = options.logLevel ?? 'errors'
  const selectedRank = CI_OUTPUT_LEVELS.indexOf(logLevel)
  for (const line of output.split(/\r?\n/)) {
    if (line === '') {
      continue
    }
    const annotation = line
      .replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, '')
      .match(/::warning::.*$/u)
    if (annotation) {
      lines.push(annotation[0])
      continue
    }
    const level = classifyCiOutputLine(line)
    const lineRank = level === undefined ? -1 : CI_OUTPUT_LEVELS.indexOf(level)
    const show =
      logLevel === 'verbose' || (lineRank >= 0 && selectedRank >= lineRank)
    if (show) {
      lines.push(line)
    } else {
      hidden += 1
    }
  }
  return { hidden, lines }
}

function main(): void {
  const { values } = parseArgs({
    allowPositionals: false,
    options: {
      describe: { default: false, type: 'boolean' },
      input: { type: 'string' },
      json: { default: false, type: 'boolean' },
      loglevel: { default: 'errors', type: 'string' },
    },
    strict: true,
  })
  if (values.describe) {
    // oxlint-disable-next-line vowen/no-direct-stream-write
    process.stdout.write(
      'Filter captured CI output using errors, warnings, info, or verbose. Each higher level includes the levels below it.\n',
    )
    return
  }
  if (!values.input) {
    throw new Error('CI output filter needs --input <path>.')
  }
  const logLevel = values.loglevel
  if (!CI_OUTPUT_LEVELS.includes(logLevel as CiOutputLevel)) {
    throw new Error(
      `CI output filter --loglevel must be one of ${CI_OUTPUT_LEVELS.join(', ')}.`,
    )
  }
  const result = filterCiOutput(readFileSync(values.input, 'utf8'), {
    logLevel: logLevel as CiOutputLevel,
  })
  if (values.json) {
    // oxlint-disable-next-line vowen/no-direct-stream-write
    process.stdout.write(`${JSON.stringify(result)}\n`)
    return
  }
  if (result.lines.length > 0) {
    // oxlint-disable-next-line vowen/no-direct-stream-write
    process.stdout.write(`${result.lines.join('\n')}\n`)
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main()
}
