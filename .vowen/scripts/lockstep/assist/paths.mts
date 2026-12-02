import { lstatSync } from 'node:fs'
import path from 'node:path'

export function relativePath(value: string): string {
  const segments = value.split('/')
  if (
    !value ||
    /[\\%\x00-\x20\x7f:]/u.test(value) ||
    segments.some(part => !part || part === '.' || part === '..')
  ) {
    throw new Error(`Expected a plain relative POSIX path: ${value}`)
  }
  return value
}

export function within(value: string, areas: readonly string[]): boolean {
  relativePath(value)
  return areas.some(
    area => value === relativePath(area) || value.startsWith(`${area}/`),
  )
}

export function physicalPath(root: string, relative: string): string {
  const segments = relativePath(relative).split('/')
  let current = root
  for (let i = 0, { length } = segments; i < length; i += 1) {
    current = path.join(current, segments[i]!)
    let stat
    try {
      stat = lstatSync(current)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        continue
      }
      throw error
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`Symlinks are not accepted: ${relative}`)
    }
  }
  return current
}

export function editablePath(
  value: string,
  input: { localAreas: string[]; testAreas: string[] },
): void {
  if (!within(value, [...input.localAreas, ...input.testAreas])) {
    throw new Error(
      `Patch is outside the declared local and test areas: ${value}`,
    )
  }
  const components = value.toLowerCase().split('/')
  if (
    components.some(
      component =>
        component.startsWith('.') ||
        /(?:allowlist|expected-fail|generated|lockstep|snapshot)/u.test(
          component,
        ),
    ) ||
    within(value, ['upstream', 'node_modules', 'dist'])
  ) {
    throw new Error(`Protected path cannot be changed: ${value}`)
  }
}
