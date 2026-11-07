import { existsSync, lstatSync } from 'node:fs'
import path from 'node:path'
import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'

const retiredGeneratedNames = new Map([
  ['keel-pack.generated.cjs', 'keel-pack.cjs'],
  ['keel-pack.snapshot.generated.cjs', '../_shared/snapshot-keel-pack.cjs'],
  ['keel-pack.excluded.generated.cjs', '../_shared/excluded-keel-pack.cjs'],
  ['dispatch-table.generated.mts', 'dispatch-table.mts'],
  ['dispatch-table.snapshot.generated.mts', 'dispatch-table-snapshot.mts'],
  ['dispatch-table.excluded.generated.mts', 'dispatch-table-excluded.mts'],
  ['dispatch-manifest.generated.json', 'dispatch-manifest.json'],
  ['validators.generated.mts', 'generated-validators.mts'],
  ['oxlint-plugin.generated.mjs', 'oxlint-plugin.mjs'],
])

export function retireGeneratedOutput(outputPath: string): void {
  const retiredName = retiredGeneratedNames.get(path.basename(outputPath))
  if (retiredName === undefined || !existsSync(outputPath)) {
    return
  }
  const output = lstatSync(outputPath)
  if (!output.isFile() || output.size === 0) {
    return
  }
  const retiredPath = path.resolve(path.dirname(outputPath), retiredName)
  if (existsSync(retiredPath) && lstatSync(retiredPath).isFile()) {
    safeDeleteSync(retiredPath)
  }
}

export function writeGeneratedOutput(
  outputPath: string,
  content: string,
): void {
  writeThroughMirrorLock(outputPath, content)
  retireGeneratedOutput(outputPath)
}
