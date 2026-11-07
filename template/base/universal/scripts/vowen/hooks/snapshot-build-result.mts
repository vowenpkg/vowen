export const SNAPSHOT_UNSUPPORTED_EXIT_CODE = 78

export function isUnsupportedSnapshotBuild(config: {
  error?: Error | undefined
  windows: boolean
  status: number | null
  signal?: string | null | undefined
  stderr: string
}): boolean {
  return (
    config.error === undefined &&
    config.windows &&
    (config.status === 134 || config.signal === 'SIGABRT') &&
    config.stderr.includes('node::Environment::Serialize(SnapshotCreator *)') &&
    config.stderr.includes('Assertion failed: (contexts_.size()) == (1)')
  )
}

export function snapshotFailureExitCode(status: number | null): number {
  return status === SNAPSHOT_UNSUPPORTED_EXIT_CODE ? 1 : status || 1
}
