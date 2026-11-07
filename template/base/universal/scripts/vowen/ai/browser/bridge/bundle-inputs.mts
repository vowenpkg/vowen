import crypto from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { compareStr } from '@fleet/lib-stable/sorts/strings'

export function browserBridgeBuildInputLabel(
  target: string,
  repoRoot: string,
): string {
  const normalizedTarget = normalizePath(target)
  const marker = '/node_modules/'
  const dependencyIndex = normalizedTarget.lastIndexOf(marker)
  if (dependencyIndex !== -1) {
    return `node_modules/${normalizedTarget.slice(dependencyIndex + marker.length)}`
  }
  const relative = normalizePath(path.relative(repoRoot, target))
  const templatePrefix = 'template/base/universal/'
  if (relative.startsWith(templatePrefix)) {
    return relative.slice(templatePrefix.length)
  }
  return relative && !relative.startsWith('../')
    ? relative
    : path.basename(normalizedTarget)
}

export async function browserBridgeBundleInputFingerprint(
  entries: readonly string[],
  repoRoot: string,
  toolInputs: readonly string[],
): Promise<string> {
  const { rolldown } = await import('rolldown')
  const files = new Set(toolInputs)
  for (const entry of entries) {
    const bundle = await rolldown({
      experimental: { attachDebugInfo: 'none' },
      input: entry,
      platform: 'node',
      tsconfig: false,
    })
    try {
      await bundle.generate({ codeSplitting: false, format: 'esm' })
      for (const target of await bundle.watchFiles) {
        files.add(target)
      }
    } finally {
      await bundle.close()
    }
  }
  const chunks: Buffer[] = []
  const sortedFiles = [...files].toSorted((left, right) =>
    compareStr(
      browserBridgeBuildInputLabel(left, repoRoot),
      browserBridgeBuildInputLabel(right, repoRoot),
    ),
  )
  for (let index = 0, { length } = sortedFiles; index < length; index += 1) {
    const target = sortedFiles[index]!
    chunks.push(
      Buffer.from(browserBridgeBuildInputLabel(target, repoRoot)),
      Buffer.from([0]),
      await readFile(target),
      Buffer.from([0]),
    )
  }
  return crypto.hash('sha256', Buffer.concat(chunks), 'hex')
}
