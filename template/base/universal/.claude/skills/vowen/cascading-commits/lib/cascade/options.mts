import { parseArgs } from 'node:util'

export const DEFAULT_CASCADE_SYNC_TARGETS = [
  'foundationals',
  'installer',
  'keel-code',
  'keel-pack',
  'presets',
  'tombstones',
] as const

export interface ParsedCascadeArgs {
  readonly dryRun: boolean
  readonly onlyRepos: ReadonlySet<string>
  readonly skipRepos: ReadonlySet<string>
  readonly syncTargets: readonly string[]
  readonly sourceRoot: string | undefined
  readonly templateSha: string
}

const CASCADE_OPTIONS = {
  'dry-run': { type: 'boolean' },
  only: { multiple: true, type: 'string' },
  skip: { multiple: true, type: 'string' },
  'source-root': { type: 'string' },
  target: { type: 'string' },
} as const

export function parseCascadeSourceArgs(argv: readonly string[]) {
  const { positionals, tokens, values } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: CASCADE_OPTIONS,
    strict: true,
    tokens: true,
  })
  if (positionals.length !== 1 || !positionals[0]?.trim()) {
    throw new Error('Supply exactly one template SHA.')
  }
  if (
    tokens.filter(
      token => token.kind === 'option' && token.name === 'source-root',
    ).length > 1 ||
    values['source-root'] === ''
  ) {
    throw new Error('Supply one nonempty source root.')
  }
  return { __proto__: null, positionals, tokens, values }
}

export function keelSyncTargetNames(
  registry: ReadonlyMap<string, { readonly scopes: readonly string[] }>,
): ReadonlySet<string> {
  const names = new Set<string>()
  for (const [name, target] of registry) {
    if (target.scopes.includes('keel')) {
      names.add(name)
    }
  }
  return names
}

// `--skip a,b --skip c` and `--only a` both carry comma-separated repo names.
function splitRepoNames(values: readonly string[] | undefined): Set<string> {
  const names = new Set<string>()
  const groups = values ?? []
  for (let index = 0, { length } = groups; index < length; index += 1) {
    const parts = groups[index]!.split(',')
    for (
      let partIndex = 0, { length: partCount } = parts;
      partIndex < partCount;
      partIndex += 1
    ) {
      const name = parts[partIndex]!
      if (name.trim()) {
        names.add(name.trim())
      }
    }
  }
  return names
}

export function parseCascadeOptions(
  argv: readonly string[],
  keelTargets: ReadonlySet<string>,
): ParsedCascadeArgs {
  const { positionals, tokens, values } = parseCascadeSourceArgs(argv)
  const optionCount = (name: string): number =>
    tokens.filter(token => token.kind === 'option' && token.name === name)
      .length
  if (optionCount('target') > 1) {
    throw new Error('--target may be supplied once.')
  }
  if (optionCount('only') > 0 && optionCount('skip') > 0) {
    throw new Error('--only and --skip are mutually exclusive.')
  }
  const selectedTarget = values.target
  if (selectedTarget !== undefined && !keelTargets.has(selectedTarget)) {
    throw new Error(`Unknown keel sync target: ${selectedTarget}`)
  }
  return {
    dryRun: values['dry-run'] === true,
    onlyRepos: splitRepoNames(values.only),
    skipRepos: splitRepoNames(values.skip),
    sourceRoot: values['source-root'],
    syncTargets:
      selectedTarget !== undefined
        ? [selectedTarget]
        : DEFAULT_CASCADE_SYNC_TARGETS,
    templateSha: positionals[0]!,
  }
}
