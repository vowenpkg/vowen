import path from 'node:path'

export interface ParsedCargoCommand {
  readonly binary: string
  readonly args: readonly string[]
}

export interface UnlockedCargoInvocation {
  readonly subcommand: string
}

const LOCKED_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'build',
  'check',
  'clippy',
  'fetch',
  'install',
  'metadata',
  'package',
  'publish',
  'run',
  'test',
  'tree',
])

const GLOBAL_FLAGS_WITH_VALUES: ReadonlySet<string> = new Set([
  '--color',
  '--config',
  '--target',
  '-Z',
])

const CARGO_DEP_SECTION_RE =
  /^\s*\[(?:workspace\.)?(?:dependencies|build-dependencies|dev-dependencies)\]\s*$/m
const CARGO_DEP_SPEC_RE =
  /^\s*(?!version\s*=|edition\s*=|rust-version\s*=|name\s*=|authors\s*=|license(?:-file)?\s*=|description\s*=|build\s*=|proc-macro\s*=)[A-Za-z0-9_-]+\s*=\s*(?:"(?:\^|~|>=?|<=?|=)?\d[^"\n]*"|'(?:\^|~|>=?|<=?|=)?\d[^'\n]*'|"(?:\*|workspace)"|'(?:\*|workspace)'|\{[^\n]*(?:version|git|path|workspace|package)\s*=)/m
const CARGO_BUILD_CODE_RE =
  /^\s*(?:build\s*=\s*(?:true|false|"[^"]+"|'[^']+')|proc-macro\s*=\s*true)\s*(?:#.*)?$/m

export function cargoSubcommand(args: readonly string[]): string | undefined {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (arg === '--') {
      return undefined
    }
    if (arg.startsWith('+') || arg === '--locked' || arg === '--frozen') {
      continue
    }
    if (GLOBAL_FLAGS_WITH_VALUES.has(arg)) {
      index += 1
      continue
    }
    if (arg.startsWith('-')) {
      continue
    }
    return arg
  }
  return undefined
}

/**
 * Find dependency-resolving/build Cargo commands without an explicit lock.
 */
export function findUnlockedCargoInvocations(
  commands: readonly ParsedCargoCommand[],
): UnlockedCargoInvocation[] {
  const findings: UnlockedCargoInvocation[] = []
  for (const parsed of commands) {
    if (path.basename(parsed.binary) !== 'cargo') {
      continue
    }
    const subcommand = cargoSubcommand(parsed.args)
    if (!subcommand || !LOCKED_SUBCOMMANDS.has(subcommand)) {
      continue
    }
    const commandEnd = parsed.args.indexOf('--')
    const cargoArgs =
      commandEnd === -1 ? parsed.args : parsed.args.slice(0, commandEnd)
    if (cargoArgs.includes('--locked') || cargoArgs.includes('--frozen')) {
      continue
    }
    findings.push({ subcommand })
  }
  return findings
}

/**
 * Detect dependency and build-code edits without firing on Cargo metadata.
 */
export function touchesCargoDependencySurface(
  filePath: string,
  content: string | undefined,
): boolean {
  if (
    !content ||
    path.basename(filePath.replaceAll('\\', '/')) !== 'Cargo.toml'
  ) {
    return false
  }
  return (
    CARGO_DEP_SECTION_RE.test(content) ||
    CARGO_DEP_SPEC_RE.test(content) ||
    CARGO_BUILD_CODE_RE.test(content)
  )
}

export function cargoManifestEditNudge(
  filePath: string,
  content: string | undefined,
): string | undefined {
  if (!touchesCargoDependencySurface(filePath, content)) {
    return undefined
  }
  return 'cargo-locked-guard: Cargo dependencies/build settings changed. Review Cargo.lock, inspect `cargo tree --locked --edges normal,build`, and review new build.rs or proc-macro code. Cargo has no no-build setting; this is a review prompt.'
}
