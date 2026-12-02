import { describe, expect, it } from 'vitest'

import { parseRemoteJson } from '../../../../../../../../../.vowen/scripts/ci/remote/variables/parse-json.mts'

describe('remote CI JSON parsing', () => {
  it('rejects prototype-pollution keys', () => {
    expect(() => parseRemoteJson('{"__proto__":{}}')).toThrow(
      'prototype pollution keys',
    )
  })

  it('rejects oversized JSON documents', () => {
    expect(() => parseRemoteJson(`"${'x'.repeat(10 * 1024 * 1024)}"`)).toThrow(
      'maximum size limit',
    )
  })
})
