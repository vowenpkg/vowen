import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, beforeEach, describe, it } from 'node:test'

import {
  cachedModelIds,
  readModelListCache,
  writeCachedModelIds,
} from '../../../../../.vowen/scripts/ai/model/list-cache.mts'
import {
  closeVowenState,
  openVowenState,
} from '../../../../../.vowen/scripts/state/db.mts'

const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-model-list-cache-test-'),
)
const originalStateDir = process.env['VOWEN_STATE_DIR']
let stateSeq = 0

after(() => {
  closeVowenState()
  if (originalStateDir === undefined) {
    delete process.env['VOWEN_STATE_DIR']
  } else {
    process.env['VOWEN_STATE_DIR'] = originalStateDir
  }
  rmSync(tempRoot, { force: true, recursive: true })
})

describe('model-list-cache', () => {
  beforeEach(() => {
    stateSeq += 1
    closeVowenState()
    process.env['VOWEN_STATE_DIR'] = path.join(tempRoot, `state-${stateSeq}`)
  })

  afterEach(() => {
    closeVowenState()
  })

  it('returns an empty map and undefined provider ids on a cold cache', () => {
    const cache = readModelListCache()
    assert.equal(cache.size, 0)
    assert.equal(cachedModelIds('fireworks-ai'), undefined)
    assert.equal(cachedModelIds('openai'), undefined)
    assert.equal(cachedModelIds('synthetic'), undefined)
  })

  it('writes and reads filtered model lists per provider and ignores empty writes', () => {
    writeCachedModelIds('fireworks-ai', [
      'fireworks-ai/accounts/fireworks/models/deepseek-v4-pro',
      'fireworks-ai/accounts/fireworks/models/kimi-k2',
      'fireworks-ai/accounts/fireworks/models/qwen3p7-plus',
    ])
    writeCachedModelIds('synthetic', ['synthetic/hf:zai-org/GLM-5.2'])

    const cache = readModelListCache()
    assert.equal(cache.size, 2)
    assert.deepEqual(cache.get('fireworks-ai'), {
      ids: [
        'fireworks-ai/accounts/fireworks/models/deepseek-v4-pro',
        'fireworks-ai/accounts/fireworks/models/qwen3p7-plus',
      ],
    })
    assert.deepEqual(cache.get('synthetic'), {
      ids: ['synthetic/hf:zai-org/GLM-5.2'],
    })

    // Empty write is a no-op and preserves the existing list.
    writeCachedModelIds('fireworks-ai', [])
    assert.deepEqual(cachedModelIds('fireworks-ai'), [
      'fireworks-ai/accounts/fireworks/models/deepseek-v4-pro',
      'fireworks-ai/accounts/fireworks/models/qwen3p7-plus',
    ])

    // Returned array is a defensive copy.
    const copy = cachedModelIds('synthetic')!
    copy.push('extra-model')
    assert.deepEqual(cachedModelIds('synthetic'), [
      'synthetic/hf:zai-org/GLM-5.2',
    ])
  })

  it('drops providers whose cached rows are all blocked or disabled', () => {
    writeCachedModelIds('fireworks-ai', [
      'fireworks-ai/accounts/fireworks/models/moonshot-v1',
    ])
    const db = openVowenState()
    db.prepare(
      'INSERT INTO offload_model (model, provider, enabled) VALUES (?, ?, ?)',
    ).run('synthetic/hf:disabled-model', 'synthetic', 0)

    const cache = readModelListCache()
    assert.equal(cache.has('fireworks-ai'), false)
    assert.equal(cache.has('synthetic'), false)
    assert.equal(cachedModelIds('fireworks-ai'), undefined)
    assert.equal(cachedModelIds('synthetic'), undefined)
  })

  it('swallows write errors when the state store cannot be opened', () => {
    const fileAsStateDir = path.join(tempRoot, `not-a-dir-${stateSeq}`)
    writeFileSync(fileAsStateDir, 'occupied', 'utf8')
    closeVowenState()
    process.env['VOWEN_STATE_DIR'] = fileAsStateDir

    assert.doesNotThrow(() => {
      writeCachedModelIds('fireworks-ai', [
        'fireworks-ai/accounts/fireworks/models/deepseek-v4-pro',
      ])
    })
  })
})
