import { createRequire } from 'node:module'

import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'

const require = createRequire(import.meta.url)

export function loadAtaModule(
  entry: 'ata-validator' | 'ata-validator/build',
): unknown {
  const env = safeProcessEnv()!
  const prior = env['ATA_NO_NATIVE']
  env['ATA_NO_NATIVE'] = '1'
  try {
    return require(entry)
  } finally {
    if (prior === undefined) {
      delete env['ATA_NO_NATIVE']
    } else {
      env['ATA_NO_NATIVE'] = prior
    }
  }
}
