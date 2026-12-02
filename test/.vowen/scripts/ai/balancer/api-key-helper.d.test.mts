import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'

import type { looksLikeKey } from '../../../../../.vowen/scripts/ai/balancer/api-key-helper.d.mts'

describe('api-key-helper.d.mts', () => {
  it('declares looksLikeKey(value: unknown): boolean', () => {
    const declPath = path.resolve(
      process.cwd(),
      '.vowen/scripts/ai/balancer/api-key-helper.d.mts',
    )
    const content = readFileSync(declPath, 'utf8')
    assert.match(
      content,
      /export declare function looksLikeKey\(value: unknown\): boolean/,
    )

    const samplePredicate: typeof looksLikeKey = (value: unknown): boolean =>
      typeof value === 'string' && value.startsWith('sk-ant-')
    assert.equal(samplePredicate('sk-ant-123'), true)
    assert.equal(samplePredicate(123), false)
  })
})
