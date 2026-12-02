import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { gitIn } from '../git.mts'
import { loadSelectionManifest } from './manifest.mts'
import type { WorkItem } from './contract.mts'
import { readBlobBytes } from './git.mts'
import { physicalPath, within } from './paths.mts'
import { entriesAt } from './prepare.mts'

export async function copyTracked(
  repo: string,
  destination: string,
): Promise<void> {
  const files = gitIn(repo, ['ls-files', '-z']).split('\0').filter(Boolean)
  for (let i = 0, { length } = files; i < length; i += 1) {
    const file = files[i]!
    if (within(file, ['upstream'])) {
      continue
    }
    const source = physicalPath(repo, file)
    const target = physicalPath(destination, file)
    await mkdir(path.dirname(target), { recursive: true })
    await copyFile(source, target)
  }
}

export async function copyUpstream(
  repo: string,
  destination: string,
  input: WorkItem,
): Promise<void> {
  const manifest = loadSelectionManifest(repo)
  const upstream = manifest.upstreams?.[input.row.upstream]
  if (!upstream) {
    throw new Error('The selected upstream is not declared.')
  }
  const source = physicalPath(repo, upstream.submodule)
  const target = physicalPath(destination, upstream.submodule)
  const files = entriesAt(source, input.row.targetSha, input.row.sparseCone)
  for (let i = 0, { length } = files; i < length; i += 1) {
    const file = files[i]!
    const filename = physicalPath(target, file.path)
    await mkdir(path.dirname(filename), { recursive: true })
    await writeFile(
      filename,
      readBlobBytes(source, input.row.targetSha, file.path),
      { mode: file.mode },
    )
  }
}
