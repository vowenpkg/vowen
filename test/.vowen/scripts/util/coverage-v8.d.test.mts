import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { Profiler } from 'node:inspector'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { mergeScriptCovs as MergeScriptCovsDecl } from '../../../../.vowen/scripts/util/coverage-v8.d.mts'

const declPath = fileURLToPath(
  new URL('../../../../.vowen/scripts/util/coverage-v8.d.mts', import.meta.url),
)
const implPath = fileURLToPath(
  new URL('../../../../.vowen/scripts/util/coverage-v8.mts', import.meta.url),
)

describe('coverage-v8.d.mts', () => {
  it('declares mergeScriptCovs matching coverage-v8.mjs', () => {
    const declContent = readFileSync(declPath, 'utf8')
    const implContent = readFileSync(implPath, 'utf8')

    assert.ok(
      declContent.includes("import type { Profiler } from 'node:inspector'"),
    )
    assert.ok(declContent.includes('export function mergeScriptCovs('))
    assert.ok(declContent.includes('scripts: Profiler.ScriptCoverage[]'))
    assert.ok(declContent.includes('Profiler.ScriptCoverage | undefined'))
    assert.ok(implContent.includes('mergeScriptCovs'))

    const stubMerge: typeof MergeScriptCovsDecl = scripts => scripts[0]
    assert.equal(stubMerge([]), undefined)

    const sample: Profiler.ScriptCoverage = {
      functions: [
        {
          functionName: 'alpha',
          isBlockCoverage: true,
          ranges: [{ count: 1, endOffset: 20, startOffset: 0 }],
        },
      ],
      scriptId: '1',
      url: 'file:///example.mjs',
    }
    assert.equal(stubMerge([sample]), sample)
  })
})
