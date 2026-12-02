import path from 'node:path'

/**
 * Resolve a Vitest snapshot directly in the repository's shared snapshot tree.
 */
export function resolveVitestSnapshotPath(
  testRoot,
  snapshotRoot,
  testPath,
  snapshotExtension,
) {
  const relative = path.relative(testRoot, testPath)
  if (
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(`Vitest test is outside its test root: ${testPath}`)
  }

  const snapshotName = relative.split(path.sep).join('__') + snapshotExtension
  return path.join(snapshotRoot, snapshotName)
}

/**
 * Generate a Vitest config that routes snapshots through the shared resolver.
 */
export function vitestConfigSource(config, repositoryRoot, executionRoot) {
  const snapshotHelper = new URL('./vitest-snapshots.mts', import.meta.url).href
  const testRoot = path.join(executionRoot, 'test')
  const snapshotRoot = path.join(repositoryRoot, 'test/snapshots/vite')
  return [
    `import { resolveVitestSnapshotPath } from ${JSON.stringify(snapshotHelper)}`,
    `const config = ${JSON.stringify(config)}`,
    `const testRoot = ${JSON.stringify(testRoot)}`,
    `const snapshotRoot = ${JSON.stringify(snapshotRoot)}`,
    'config.test.resolveSnapshotPath = (testPath, extension) =>',
    '  resolveVitestSnapshotPath(testRoot, snapshotRoot, testPath, extension)',
    'export default config',
    '',
  ].join('\n')
}
