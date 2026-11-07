import crypto from 'node:crypto'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

export function browserExecutableArtifactFilename(
  name: 'background' | 'navigator-view' | 'launcher' | 'npm-visit',
  bytes: string | Uint8Array,
): string {
  return `${name}.${crypto.hash('sha256', bytes, 'hex')}.generated.js`
}

export function browserWorkerManifestFilename(
  manifest: unknown,
): string | undefined {
  if (!isPlainObject(manifest) || !isPlainObject(manifest['background'])) {
    return undefined
  }
  const background = manifest['background']
  const worker = background['service_worker']
  return background['type'] === 'module' &&
    typeof worker === 'string' &&
    /^background\.[a-f\d]{64}\.generated\.js$/u.test(worker)
    ? worker
    : undefined
}

export function browserExecutableReference(
  filenames: ReadonlyMap<string, string>,
  source: string,
): string {
  const filename = filenames.get(source)
  if (filename === undefined) {
    throw new Error(
      `Browser executable reference is missing. Where: extension staging. Saw: ${source}; wanted a bundled executable. Fix: register the executable before writing the manifest.`,
    )
  }
  return filename
}
