import { expect, it } from 'vitest'
import {
  createNpmMetaCache,
  getCachePeers,
  getDefaultMetaCache,
  getStaleMeta,
  registerCachePeers,
  rememberStaleMeta,
} from '../../../packages/pasta/src/eco/npm/meta-cache/browser.mts'

it('memoizes the default browser cache and preserves separately registered companion identities', async () => {
  const defaultCache = getDefaultMetaCache()
  expect(getDefaultMetaCache()).toBe(defaultCache)
  const cache = createNpmMetaCache({ prefix: 'vowen-peer-fixture' })
  const peers = registerCachePeers(cache, 'vowen-explicit-peers')
  expect(getCachePeers(cache)).toBe(peers)
  expect(peers.stale).not.toBe(cache)
  expect(peers.storm).not.toBe(cache)
  expect(peers.stale).not.toBe(peers.storm)
  const meta = {
    name: 'fixture',
    versions: { '1.0.0': { name: 'fixture', version: '1.0.0' } },
  }
  await rememberStaleMeta(cache, 'fixture-key', meta)
  meta.versions['1.0.0'].name = 'caller mutation'
  expect(await getStaleMeta(cache, 'fixture-key')).toEqual({
    name: 'fixture',
    versions: { '1.0.0': { name: 'fixture', version: '1.0.0' } },
  })
  expect(await cache.get('fixture-key')).toBeUndefined()
})
