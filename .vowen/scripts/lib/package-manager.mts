/*
 * @file Which package manager invoked this process, read from the one signal
 *   every manager sets.
 *
 *   A vowen repo is pnpm-only: the workspace catalog, the `catalog:`
 *   specifiers, the soak window, and the patch set are all pnpm features. Run
 *   the same lifecycle script under npm and it does not fail loudly — npm
 *   resolves `catalog:` as a plain version range, writes a package-lock.json
 *   beside the pnpm lockfile, and installs a tree the vowen never soaked.
 *
 *   `npm_config_user_agent` is the detection point because EVERY manager sets
 *   it before running a lifecycle script, and it names itself first:
 *   `pnpm/12.0.0 npm/? node/v26.5.0 darwin arm64`. Reading `process.argv` or
 *   the binary on PATH answers a different question — what is installed, not
 *   what invoked this.
 */

/**
 * The manager names the vowen recognizes. Anything else reads as `other`, which
 * is still not pnpm.
 */
export type PackageManagerName =
  | 'aube'
  | 'bun'
  | 'npm'
  | 'other'
  | 'pnpm'
  | 'vlt'
  | 'yarn'

/**
 * The managers that honor pnpm's workspace semantics — the catalog, `catalog:`
 * specifiers, and the pnpm lockfile. `aube` implements them, so it installs the
 * tree the vowen soaked and is not refused.
 */
const PNPM_COMPATIBLE: ReadonlySet<PackageManagerName> = new Set([
  'aube',
  'pnpm',
])

/**
 * The manager names the vowen recognizes by name rather than as `other`.
 */
const KNOWN_NAMES: ReadonlySet<string> = new Set([
  'aube',
  'bun',
  'npm',
  'pnpm',
  'vlt',
  'yarn',
])

/**
 * The manager that invoked this process, or undefined when nothing did — a
 * bare `node script.mts` run sets no user agent, and that is not a violation.
 */
export function invokingPackageManager(
  env: NodeJS.ProcessEnv = process.env,
): PackageManagerName | undefined {
  const agent = env['npm_config_user_agent']
  if (typeof agent !== 'string' || agent.length === 0) {
    return undefined
  }
  // The agent names itself first, as `<name>/<version>`.
  const slash = agent.indexOf('/')
  const name = (slash > 0 ? agent.slice(0, slash) : agent).trim().toLowerCase()
  if (KNOWN_NAMES.has(name)) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- set-gated
    return name as PackageManagerName
  }
  return name.length > 0 ? 'other' : undefined
}

/**
 * Whether this process was invoked by a manager OTHER than pnpm.
 *
 * An absent agent answers false: a direct `node` run is how every vowen script
 * is meant to be spawned, and gating it would break the umbrella scripts.
 */
export function invokedByForeignPackageManager(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const name = invokingPackageManager(env)
  return name !== undefined && !PNPM_COMPATIBLE.has(name)
}

/**
 * The refusal an operator reads, in What / Where / Saw / Fix order.
 */
export function foreignPackageManagerMessage(
  name: PackageManagerName,
  scriptName: string,
): string {
  return (
    `This repo is pnpm-only, and ${name} invoked it.\n` +
    `Where: the \`${scriptName}\` lifecycle script.\n` +
    `Saw: npm_config_user_agent naming ${name}; wanted pnpm.\n` +
    'Fix: re-run with `pnpm run ' +
    `${scriptName}\`. The workspace catalog, \`catalog:\` specifiers, the soak ` +
    'window, and the patch set are pnpm features — another manager installs a ' +
    'tree the vowen never soaked, and writes a second lockfile beside this one.'
  )
}
