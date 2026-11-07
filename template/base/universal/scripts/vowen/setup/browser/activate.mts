import { rename } from 'node:fs/promises'

import { safeDelete } from '@fleet/lib-stable/fs/safe'
import { errorMessage } from '@fleet/lib-stable/errors/message'

export interface BrowserBridgeActivationDependencies<ManifestSnapshot> {
  active: string
  previous: string
  readManifest: () => Promise<ManifestSnapshot>
  renamePath?: typeof rename | undefined
  restoreManifest: (previous: ManifestSnapshot | undefined) => Promise<void>
  staged: string
  verify: () => Promise<void>
  writeManifest: () => Promise<void>
}

export async function activateBrowserBridgeArtifact<ManifestSnapshot>(
  config: BrowserBridgeActivationDependencies<ManifestSnapshot>,
): Promise<void> {
  const options = { __proto__: null, ...config }
  const renamePath = options.renamePath ?? rename
  let priorManifest: ManifestSnapshot | undefined
  let backedUp = false
  let activated = false
  let manifestChanged = false
  try {
    priorManifest = await options.readManifest()
    await safeDelete(options.previous)
    await renamePath(options.active, options.previous)
      .then(() => {
        backedUp = true
      })
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') {
          throw error
        }
      })
    await renamePath(options.staged, options.active)
    activated = true
    manifestChanged = true
    await options.writeManifest()
    await options.verify()
    await safeDelete(options.previous)
  } catch (error) {
    const rollbackErrors: unknown[] = []
    if (activated) {
      await safeDelete(options.active).catch(rollbackError => {
        rollbackErrors.push(rollbackError)
      })
    }
    if (backedUp) {
      await renamePath(options.previous, options.active).catch(
        rollbackError => {
          rollbackErrors.push(rollbackError)
        },
      )
    }
    if (manifestChanged) {
      await options.restoreManifest(priorManifest).catch(rollbackError => {
        rollbackErrors.push(rollbackError)
      })
    }
    if (rollbackErrors.length > 0) {
      throw new AggregateError(
        [error, ...rollbackErrors],
        `Browser bridge activation rollback failed. Where: ${options.previous}. Saw: ${rollbackErrors.map(errorMessage).join('; ')}; wanted the previous installation and manifest restored. Fix: preserve the previous directory, repair the active path, and retry ai:drive:setup.`,
      )
    }
    throw error
  }
}
