import {
  commandsFor,
  normalizeNewlineSeparators,
} from '../_shared/shell/command.mts'

const SEARCH_BINARIES: readonly string[] = ['find', 'grep', 'rg']

const NOT_A_SEARCH_FLAGS: ReadonlySet<string> = new Set([
  '--delete',
  '--help',
  '--version',
  '-delete',
  '-exec',
  '-execdir',
  '-h',
  '-ok',
])

export function pipelineHeadSegments(command: string): string[] {
  const flat = normalizeNewlineSeparators(command)
  const statements = flat.split(/;|&&|\|\|/)
  const heads: string[] = []
  for (let i = 0, { length } = statements; i < length; i += 1) {
    const statement = statements[i]!
    const pipeAt = statement.indexOf('|')
    heads.push(pipeAt === -1 ? statement : statement.slice(0, pipeAt))
  }
  return heads
}

export function isNonSearchInvocation(args: readonly string[]): boolean {
  return args.some(arg => NOT_A_SEARCH_FLAGS.has(arg))
}

export function searchesAtPipelineHead(command: string): string[] {
  const found: string[] = []
  const heads = pipelineHeadSegments(command)
  for (let i = 0, { length } = heads; i < length; i += 1) {
    const head = heads[i]!
    for (let j = 0, jLen = SEARCH_BINARIES.length; j < jLen; j += 1) {
      const binary = SEARCH_BINARIES[j]!
      if (found.includes(binary)) {
        continue
      }
      const matches = commandsFor(head, binary)
      if (matches.some(match => !isNonSearchInvocation(match.args))) {
        found.push(binary)
      }
    }
  }
  return found
}
