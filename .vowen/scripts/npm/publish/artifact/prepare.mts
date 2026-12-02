import { mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { safeDelete } from '../../../fs/safe.mts'
import { createStateMachine } from '../../../state-machine.mts'

import type { defaultPackTarball } from '../../../registry/npm/default-pack-tarball.mts'
import { selectNpmReleaseArtifact } from './select.mts'
import type {
  NpmArtifactSelectionExpectation,
  SelectedNpmReleaseArtifact,
} from './select.mts'

export interface PreparedNpmReleaseArtifact {
  selected: SelectedNpmReleaseArtifact['selected']
  packageSha256: string
  packTarball: typeof defaultPackTarball
  cleanup(): Promise<void>
}

export interface PrepareNpmReleaseArtifactOptions {
  selectArtifact?: typeof selectNpmReleaseArtifact | undefined
}

export async function prepareNpmReleaseArtifact(
  expected: NpmArtifactSelectionExpectation,
  options?: PrepareNpmReleaseArtifactOptions | undefined,
): Promise<PreparedNpmReleaseArtifact> {
  const normalizedOptions = { __proto__: null, ...options }
  const packageName = expected.packageName
  const packageVersion = expected.packageVersion
  const selected = await (
    normalizedOptions.selectArtifact ?? selectNpmReleaseArtifact
  )(expected)
  if (
    selected.selected.packageName !== packageName ||
    selected.selected.packageVersion !== packageVersion
  ) {
    throw new Error('Selected npm artifact package identity is invalid.')
  }

  let directory: string | undefined
  try {
    const artifactDirectory = await mkdtemp(
      path.join(os.tmpdir(), 'npm-release-package-'),
    )
    directory = artifactDirectory
    const tarballPath = path.join(artifactDirectory, 'package.tgz')
    await writeFile(tarballPath, selected.artifact.packageBytes, {
      flag: 'wx',
      mode: 0o600,
    })
    const cleanupMachine = createStateMachine<
      'active' | 'cleaning' | 'cleaned'
    >('active', {
      active: ['cleaning'],
      cleaning: ['cleaned', 'active'],
      cleaned: [],
    })
    let cleanupInFlight: Promise<void> | undefined
    async function cleanup(): Promise<void> {
      if (cleanupMachine.current() === 'cleaned') {
        return
      }
      if (cleanupInFlight) {
        return cleanupInFlight
      }
      cleanupMachine.transition('cleaning')
      cleanupInFlight = (async () => {
        try {
          await safeDelete(artifactDirectory)
          cleanupMachine.transition('cleaned')
        } catch {
          cleanupInFlight = undefined
          cleanupMachine.transition('active')
          throw new Error('Cannot remove temporary npm release package files.')
        }
      })()
      return cleanupInFlight
    }
    async function packTarball(
      name: string,
      version: string,
    ): Promise<string | undefined> {
      if (cleanupMachine.current() !== 'active') {
        throw new Error('Prepared npm release artifact is closed.')
      }
      if (name !== packageName || version !== packageVersion) {
        throw new Error(
          'Prepared npm release artifact package identity differs.',
        )
      }
      return tarballPath
    }
    return {
      selected: selected.selected,
      packageSha256: selected.artifact.receipt.packageSha256,
      packTarball,
      cleanup,
    }
  } catch {
    if (directory !== undefined) {
      try {
        await safeDelete(directory)
      } catch {
        throw new Error('Cannot remove temporary npm release package files.')
      }
    }
    throw new Error('Cannot prepare the selected npm release artifact.')
  }
}
