import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  dirtyEntry,
  LOCK_POLL_INTERVAL_MS,
  LOCK_WAIT_TIMEOUT_MS,
  readTypecheckVerdict,
  typecheckCacheKey,
  verdictPath,
  waitForTypecheckTurn,
  writeTypecheckVerdict,
} from '../../../../../../template/base/universal/.git-hooks/_shared/typecheck-cache.mts'

describe('typecheck-cache', () => {
  it('exposes positive lock timeout and poll interval constants', () => {
    assert.equal(LOCK_WAIT_TIMEOUT_MS, 180_000)
    assert.equal(LOCK_POLL_INTERVAL_MS, 250)
  })

  it('computes order-independent 32-char hex cache keys', () => {
    const k1 = typecheckCacheKey('abc123', ['b.ts:10:2', 'a.ts:5:1'])
    const k2 = typecheckCacheKey('abc123', ['a.ts:5:1', 'b.ts:10:2'])
    const k3 = typecheckCacheKey('def456', ['a.ts:5:1', 'b.ts:10:2'])
    const kEmpty = typecheckCacheKey('abc123', [])

    assert.match(k1, /^[0-9a-f]{32}$/)
    assert.equal(k1, k2)
    assert.notEqual(k1, k3)
    assert.notEqual(k1, kEmpty)
  })

  it('formats dirtyEntry with stat metadata or missing fallback', () => {
    const seen: string[] = []
    const present = dirtyEntry('/repo', 'src/index.mts', p => {
      seen.push(p)
      return { size: 42, mtimeMs: 1_700_000_000 }
    })
    assert.equal(present, 'src/index.mts:42:1700000000')
    assert.deepEqual(seen, [path.join('/repo', 'src/index.mts')])

    const absent = dirtyEntry('/repo', 'src/gone.mts', () => undefined)
    assert.equal(absent, 'src/gone.mts:missing')
  })

  it('builds verdictPath inside cacheDir', () => {
    assert.equal(
      verdictPath('/tmp/cache', 'deadbeef'),
      path.join('/tmp/cache', 'deadbeef.json'),
    )
  })

  it('writes and reads valid verdicts, and returns undefined on misses or corrupt files', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tc-cache-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const cacheDir = path.join(dir, 'nested', 'cache')
    assert.equal(readTypecheckVerdict(cacheDir, 'missing'), undefined)

    writeTypecheckVerdict(cacheDir, 'pass', { status: 0, output: 'clean\n' })
    assert.deepEqual(readTypecheckVerdict(cacheDir, 'pass'), {
      status: 0,
      output: 'clean\n',
    })

    writeFileSync(verdictPath(cacheDir, 'corrupt'), '{not json')
    assert.equal(readTypecheckVerdict(cacheDir, 'corrupt'), undefined)

    writeFileSync(verdictPath(cacheDir, 'null'), 'null')
    assert.equal(readTypecheckVerdict(cacheDir, 'null'), undefined)

    writeFileSync(
      verdictPath(cacheDir, 'bad-shape'),
      JSON.stringify({ status: '0', output: 123 }),
    )
    assert.equal(readTypecheckVerdict(cacheDir, 'bad-shape'), undefined)
  })

  it('swallows write errors when cacheDir cannot be created', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tc-readonly-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const blockingFile = path.join(dir, 'not-a-dir')
    writeFileSync(blockingFile, 'x')

    assert.doesNotThrow(() => {
      writeTypecheckVerdict(blockingFile, 'k', { status: 1, output: 'err' })
    })
  })

  it('waitForTypecheckTurn handles immediate acquire, peer-finished, polling, and timeout', () => {
    assert.equal(
      waitForTypecheckTurn({
        tryAcquire: () => true,
        cacheHit: () => false,
        now: () => 0,
        sleep: () => {},
      }),
      'acquired',
    )

    assert.equal(
      waitForTypecheckTurn({
        tryAcquire: () => false,
        cacheHit: () => true,
        now: () => 0,
        sleep: () => {},
      }),
      'peer-finished',
    )

    let time = 100
    let polls = 0
    const sleeps: number[] = []
    assert.equal(
      waitForTypecheckTurn(
        {
          tryAcquire: () => {
            polls += 1
            return polls >= 3
          },
          cacheHit: () => false,
          now: () => time,
          sleep: ms => {
            sleeps.push(ms)
            time += ms
          },
        },
        1000,
        50,
      ),
      'acquired',
    )
    assert.deepEqual(sleeps, [50, 50])

    let clock = 0
    assert.equal(
      waitForTypecheckTurn(
        {
          tryAcquire: () => false,
          cacheHit: () => false,
          now: () => clock,
          sleep: ms => {
            clock += ms
          },
        },
        100,
        60,
      ),
      'timeout',
    )
    assert.equal(clock, 120)
  })
})
