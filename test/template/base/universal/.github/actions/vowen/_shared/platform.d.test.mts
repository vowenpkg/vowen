import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { canonicalPlatform as CanonicalPlatformDecl } from '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/platform.d.mts'
import { canonicalPlatform } from '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/platform.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/platform.d.mts',
    import.meta.url,
  ),
)

describe('platform.d.mts', () => {
  it('declares canonicalPlatform matching platform.mjs', () => {
    const content = readFileSync(declPath, 'utf8')
    assert.ok(
      content.includes('export function canonicalPlatform(): string'),
      'missing declaration: export function canonicalPlatform(): string',
    )

    const typedCanonicalPlatform: typeof CanonicalPlatformDecl =
      canonicalPlatform
    assert.equal(typeof typedCanonicalPlatform, 'function')

    const platform = typedCanonicalPlatform()
    assert.match(platform, /^(darwin|linux|win)-(arm64|x64)(-musl)?$/u)
  })
})
