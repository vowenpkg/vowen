import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  freezeReviewScope,
  riskDimensions,
} from '../../../../../.vowen/scripts/ai/review/scope.mts'
import type { ReviewGit } from '../../../../../.vowen/scripts/ai/review/scope.mts'

describe('riskDimensions', () => {
  it('returns an empty list for empty or non-risky file paths', () => {
    assert.deepEqual(riskDimensions([]), [])
    assert.deepEqual(
      riskDimensions(['README.md', 'src/utils/format.mts', 'docs/guide.txt']),
      [],
    )
  })

  it('detects security dimension from matching segments or file stems', () => {
    for (const keyword of [
      'auth',
      'credential',
      'crypto',
      'permission',
      'policy',
      'security',
      'token',
    ]) {
      assert.deepEqual(riskDimensions([`src/${keyword}/helper.mts`]), [
        'security',
      ])
      assert.deepEqual(riskDimensions([`src/${keyword}.mts`]), ['security'])
    }
  })

  it('detects database dimension from segments, stems, or .sql files', () => {
    for (const keyword of ['database', 'db', 'migration', 'migrations']) {
      assert.deepEqual(riskDimensions([`packages/${keyword}/index.ts`]), [
        'database',
      ])
      assert.deepEqual(riskDimensions([`packages/${keyword}.ts`]), ['database'])
    }
    assert.deepEqual(riskDimensions(['queries/001_init.sql']), ['database'])
  })

  it('detects performance dimension from segments or stems', () => {
    for (const keyword of [
      'benchmark',
      'benchmarks',
      'compiler',
      'parser',
      'performance',
      'wasm',
    ]) {
      assert.deepEqual(riskDimensions([`tools/${keyword}/run.ts`]), [
        'performance',
      ])
    }
    for (const stem of [
      'benchmark',
      'compiler',
      'parser',
      'performance',
      'wasm',
    ]) {
      assert.deepEqual(riskDimensions([`tools/${stem}.ts`]), ['performance'])
    }
  })

  it('normalizes separators/casing and deduplicates combined dimensions', () => {
    const dimensions = riskDimensions([
      'SRC\\AUTH\\Token.TS',
      'db\\Schema.SQL',
      'src\\WASM\\Parser.rs',
      'src/security/policy.ts',
    ])
    assert.deepEqual(dimensions, ['security', 'database', 'performance'])
  })
})

describe('freezeReviewScope', () => {
  it('resolves baseSha and mergeBase and formats the git range', async () => {
    const calls: Array<{ args: readonly string[]; cwd: string | undefined }> =
      []
    const git: ReviewGit = async (args, cwd) => {
      calls.push({ args, cwd })
      if (args[0] === 'rev-parse') {
        return 'base-sha-123'
      }
      if (args[0] === 'merge-base') {
        return 'merge-base-456'
      }
      throw new Error(`Unexpected git call: ${args.join(' ')}`)
    }

    const scope = await freezeReviewScope(
      'origin/main',
      'head-sha-789',
      git,
      '/repo/root',
    )

    assert.deepEqual(scope, {
      baseRef: 'origin/main',
      baseSha: 'base-sha-123',
      headSha: 'head-sha-789',
      mergeBase: 'merge-base-456',
      range: 'merge-base-456..head-sha-789',
    })
    assert.deepEqual(calls, [
      { args: ['rev-parse', 'origin/main^{commit}'], cwd: '/repo/root' },
      {
        args: ['merge-base', 'base-sha-123', 'head-sha-789'],
        cwd: '/repo/root',
      },
    ])
  })

  it('passes undefined cwd when omitted and propagates git errors', async () => {
    const seenCwds: Array<string | undefined> = []
    const git: ReviewGit = async (args, cwd) => {
      seenCwds.push(cwd)
      if (args[0] === 'rev-parse') {
        return 'base-sha'
      }
      throw new Error('merge-base failed')
    }

    await assert.rejects(
      () => freezeReviewScope('main', 'head-sha', git),
      /merge-base failed/,
    )
    assert.deepEqual(seenCwds, [undefined, undefined])
  })
})
