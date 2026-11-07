import { gitSync } from '../git/exec.mts'

export function expandStagedRenameSources(
  cwd: string,
  paths: ReadonlySet<string>,
): Set<string> | undefined {
  const result = gitSync(
    [
      'diff',
      '--cached',
      '--name-status',
      '--diff-filter=R',
      '--find-renames',
      '-z',
    ],
    { cwd, stdioString: false, timeout: 60_000 },
  )
  if (result.status !== 0) {
    return undefined
  }
  const selected = new Set(paths)
  const fields = String(result.stdout ?? '').split('\0')
  for (let index = 0; index + 2 < fields.length; index += 3) {
    const source = fields[index + 1]!
    const destination = fields[index + 2]!
    if (selected.has(destination)) {
      selected.add(source)
    }
  }
  return selected
}
