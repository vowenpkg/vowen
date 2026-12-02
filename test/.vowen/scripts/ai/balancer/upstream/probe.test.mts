import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { probeUpstreamOnce } from '../../../../../../.vowen/scripts/ai/balancer/upstream/probe.mts'
import type { UpstreamAddress } from '../../../../../../.vowen/scripts/ai/balancer/transport.mts'

describe('probeUpstreamOnce', () => {
  it('deduplicates concurrent probes for the same probe function and upstream', async () => {
    let calls = 0
    let resolveProbe!: (value: boolean) => void
    const probe = async (upstream: UpstreamAddress): Promise<boolean> => {
      calls += 1
      assert.deepEqual(upstream, { host: '127.0.0.1', port: 9001 })
      return new Promise<boolean>(resolve => {
        resolveProbe = resolve
      })
    }

    const upstream: UpstreamAddress = { host: '127.0.0.1', port: 9001 }
    const first = probeUpstreamOnce(probe, upstream)
    const second = probeUpstreamOnce(probe, { host: '127.0.0.1', port: 9001 })

    assert.notEqual(first, second)
    await Promise.resolve()
    assert.equal(calls, 1)

    resolveProbe(true)
    const [r1, r2] = await Promise.all([first, second])
    assert.equal(r1, true)
    assert.equal(r2, true)
  })

  it('starts a fresh probe after a previous probe settles', async () => {
    let calls = 0
    const results = [true, false]
    const probe = async (): Promise<boolean> => {
      const value = results[calls] ?? false
      calls += 1
      return value
    }

    const upstream: UpstreamAddress = { host: 'localhost', port: 9002 }
    assert.equal(await probeUpstreamOnce(probe, upstream), true)
    assert.equal(await probeUpstreamOnce(probe, upstream), false)
    assert.equal(calls, 2)
  })

  it('clears pending entry when the probe rejects so subsequent calls retry', async () => {
    let calls = 0
    const probe = async (): Promise<boolean> => {
      calls += 1
      if (calls === 1) {
        throw new Error('probe failed')
      }
      return true
    }

    const upstream: UpstreamAddress = { host: '127.0.0.1', port: 9003 }
    await assert.rejects(probeUpstreamOnce(probe, upstream), /probe failed/)
    assert.equal(await probeUpstreamOnce(probe, upstream), true)
    assert.equal(calls, 2)
  })

  it('does not deduplicate when host or port differs and preserves newer entry on cleanup', async () => {
    let calls = 0
    const resolvers = new Map<string, (value: boolean) => void>()
    const probe = async (upstream: UpstreamAddress): Promise<boolean> => {
      calls += 1
      const key = `${upstream.host}:${upstream.port}`
      return new Promise<boolean>(resolve => {
        resolvers.set(key, resolve)
      })
    }

    const p1 = probeUpstreamOnce(probe, { host: '127.0.0.1', port: 9101 })
    const p2 = probeUpstreamOnce(probe, { host: '127.0.0.1', port: 9102 })
    const p3 = probeUpstreamOnce(probe, { host: '127.0.0.2', port: 9102 })

    assert.notEqual(p1, p2)
    assert.notEqual(p2, p3)
    await Promise.resolve()
    assert.equal(calls, 3)

    // Settle p1 first while p3 is the active pending entry in the WeakMap.
    resolvers.get('127.0.0.1:9101')!(true)
    assert.equal(await p1, true)

    // p3 should still be deduplicated because p1's finally did not delete p3's entry.
    const p3Dup = probeUpstreamOnce(probe, { host: '127.0.0.2', port: 9102 })
    await Promise.resolve()
    assert.equal(calls, 3)

    resolvers.get('127.0.0.1:9102')!(false)
    resolvers.get('127.0.0.2:9102')!(true)
    assert.equal(await p2, false)
    assert.equal(await p3, true)
    assert.equal(await p3Dup, true)
  })
})
