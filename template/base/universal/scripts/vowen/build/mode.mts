export type BuildMode = 'dev' | 'debug' | 'prod'

export interface BuildModeOptions {
  defaultMode?: BuildMode | undefined
}

export function resolveBuildMode(
  argv: readonly string[],
  options: BuildModeOptions = {},
): BuildMode {
  const dev = argv.includes('--dev')
  const debug = argv.includes('--debug')
  const prod = argv.includes('--prod')
  if (prod && (dev || debug)) {
    throw new Error(
      'Conflicting build modes. Where: build arguments. Saw --prod with --dev or --debug; wanted one mode. Fix: select development, debug development, or production.',
    )
  }
  return debug
    ? 'debug'
    : dev
      ? 'dev'
      : prod
        ? 'prod'
        : (options.defaultMode ?? 'dev')
}
