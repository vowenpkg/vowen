import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import { parseJson } from '@fleet/lib-stable/json/parse'

import { isBlockedProviderReference } from '../../provider-policy.mts'

export const MAX_OPENCODE_CATALOG_BYTES = 16 * 1024 ** 2

function catalogRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function catalogError(where: string): Error {
  return new Error(
    `OpenCode catalog rejected. Where: ${where}. Saw: missing, invalid, changed, or oversized catalog; wanted a stable provider metadata object within ${MAX_OPENCODE_CATALOG_BYTES} bytes. Fix: refresh the catalog or repair OPENCODE_MODELS_PATH before launching.`,
  )
}

export function filterOpenCodeV1Catalog(content: string): string {
  if (Buffer.byteLength(content) > MAX_OPENCODE_CATALOG_BYTES) {
    throw catalogError('catalog input')
  }
  let catalog: unknown
  try {
    catalog = parseJson(content)
  } catch {
    throw catalogError('catalog input')
  }
  if (!catalogRecord(catalog)) {
    throw catalogError('catalog input')
  }
  for (const [providerID, provider] of Object.entries(catalog)) {
    if (!catalogRecord(provider) || !catalogRecord(provider['models'])) {
      throw catalogError('provider metadata')
    }
    const blockedProvider = [
      providerID,
      provider['id'],
      provider['name'],
      provider['api'],
    ].some(isBlockedProviderReference)
    for (const [modelID, model] of Object.entries(provider['models'])) {
      if (!catalogRecord(model)) {
        throw catalogError('model metadata')
      }
      const upstream = catalogRecord(model['provider']) ? model['provider'] : {}
      if (
        blockedProvider ||
        [
          modelID,
          model['id'],
          model['modelID'],
          model['name'],
          model['family'],
          model['api'],
          upstream['api'],
        ].some(isBlockedProviderReference)
      ) {
        delete provider['models'][modelID]
      }
    }
  }
  return JSON.stringify(catalog)
}

export async function readOpenCodeV1Catalog(
  sourcePath: string,
): Promise<string> {
  const file = await fs.open(
    sourcePath,
    constants.O_RDONLY | constants.O_NONBLOCK,
  )
  try {
    // oxlint-disable-next-line keel/prefer-exists-sync -- descriptor metadata
    const before = await file.stat()
    if (!before.isFile() || before.size > MAX_OPENCODE_CATALOG_BYTES) {
      throw catalogError(sourcePath)
    }
    const buffer = Buffer.alloc(before.size + 1)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(
        buffer,
        offset,
        buffer.length - offset,
        offset,
      )
      if (bytesRead === 0) {
        break
      }
      offset += bytesRead
    }
    // oxlint-disable-next-line keel/prefer-exists-sync -- descriptor metadata
    const after = await file.stat()
    if (
      offset !== before.size ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs ||
      before.ctimeMs !== after.ctimeMs
    ) {
      throw catalogError(sourcePath)
    }
    return filterOpenCodeV1Catalog(buffer.subarray(0, offset).toString('utf8'))
  } finally {
    await file.close()
  }
}
