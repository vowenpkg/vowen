import { runCapture } from '../shared.mts'

import type { WorkspaceManifestShape } from './workspace.mts'

export interface GitAttribute {
  path: string
  value: string
}

/**
 * Return package CLI targets in manifest order.
 */
export function packageBinPaths(manifest: WorkspaceManifestShape): string[] {
  const bin = manifest.bin
  const paths = typeof bin === 'string' ? [bin] : Object.values(bin ?? {})
  return paths.filter((value): value is string => typeof value === 'string')
}

/**
 * Parse `git check-attr -z eol -- <paths>` without splitting on filenames.
 */
export function parseEolCheckAttr(output: string): GitAttribute[] | undefined {
  const fields = output.split('\0')
  if (fields.at(-1) === '') fields.pop()
  if (fields.length === 0 || fields.length % 3 !== 0) return undefined

  const attributes: GitAttribute[] = []
  for (let i = 0; i < fields.length; i += 3) {
    if (fields[i + 1] !== 'eol') return undefined
    attributes.push({ path: fields[i]!, value: fields[i + 2]! })
  }
  return attributes
}

export function binEolProblems(
  paths: readonly string[],
  attributes: readonly GitAttribute[],
): string[] {
  if (paths.length !== attributes.length) return [...paths]
  const problems: string[] = []
  for (let i = 0; i < paths.length; i += 1) {
    const expectedPath = paths[i]!
    const actual = attributes[i]!
    if (actual.path !== expectedPath || actual.value !== 'lf') {
      problems.push(expectedPath)
    }
  }
  return problems
}

/**
 * Query the current checkout's effective EOL rule for every package bin.
 */
export async function checkPackageBinEol(
  dir: string,
  manifest: WorkspaceManifestShape,
): Promise<string[]> {
  const paths = packageBinPaths(manifest)
  if (paths.length === 0) return []

  const result = await runCapture(
    'git',
    ['check-attr', '-z', 'eol', '--', ...paths],
    dir,
    { captureStderr: true },
  )
  const attributes =
    result.code === 0 ? parseEolCheckAttr(result.stdout) : undefined
  return attributes ? binEolProblems(paths, attributes) : paths
}
