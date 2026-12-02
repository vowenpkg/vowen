import assert from 'node:assert/strict'
import test from 'node:test'

import {
  COMPOSITE_ACTION_PORTS,
  portedUpstreams,
  splitSlug,
  upstreamSubmoduleName,
} from '../../../../.vowen/scripts/github/action-port-map.mts'

test('splitSlug parses valid owner/repo slugs and rejects malformed ones', () => {
  assert.deepEqual(splitSlug('actions/checkout'), {
    owner: 'actions',
    repo: 'checkout',
  })
  assert.deepEqual(splitSlug('rust-lang/crates.io-auth-action'), {
    owner: 'rust-lang',
    repo: 'crates.io-auth-action',
  })
  assert.deepEqual(splitSlug('owner_1/repo_2'), {
    owner: 'owner_1',
    repo: 'repo_2',
  })

  assert.equal(splitSlug(''), undefined)
  assert.equal(splitSlug('actions'), undefined)
  assert.equal(splitSlug('actions/'), undefined)
  assert.equal(splitSlug('/checkout'), undefined)
  assert.equal(splitSlug('actions/checkout/extra'), undefined)
  assert.equal(splitSlug('actions/check out'), undefined)
  assert.equal(splitSlug('actions/@checkout'), undefined)
})

test('upstreamSubmoduleName formats valid slugs and falls back for non-standard slugs', () => {
  assert.equal(
    upstreamSubmoduleName('actions/checkout'),
    'upstream/actions-checkout',
  )
  assert.equal(
    upstreamSubmoduleName('softprops/action-gh-release'),
    'upstream/softprops-action-gh-release',
  )
  assert.equal(
    upstreamSubmoduleName('actions/cache/restore'),
    'upstream/actions-cache-restore',
  )
  assert.equal(upstreamSubmoduleName('single'), 'upstream/single')
})

test('portedUpstreams returns unique sorted upstreams for default and custom port maps', () => {
  const defaults = portedUpstreams()
  assert.ok(defaults.length > 0)
  assert.deepEqual(defaults, [...new Set(defaults)].toSorted())
  assert.ok(defaults.includes('actions/checkout'))
  assert.ok(defaults.includes('actions/toolkit'))
  assert.ok(defaults.includes('pnpm/action-setup'))

  assert.deepEqual(portedUpstreams({}), [])
  assert.deepEqual(
    portedUpstreams({
      alpha: [],
      beta: [
        { portedAt: 'v2.0.0', upstream: 'zeta/tool' },
        { portedAt: 'v1.0.0', upstream: 'alpha/tool' },
      ],
      gamma: [{ portedAt: 'v2.0.0', upstream: 'zeta/tool' }],
    }),
    ['alpha/tool', 'zeta/tool'],
  )
})

test('COMPOSITE_ACTION_PORTS entries are structurally well-formed', () => {
  for (const [composite, ports] of Object.entries(COMPOSITE_ACTION_PORTS)) {
    assert.ok(composite.length > 0)
    assert.ok(Array.isArray(ports))
    for (const port of ports) {
      assert.ok(splitSlug(port.upstream), `invalid slug: ${port.upstream}`)
      assert.ok(port.portedAt.length > 0)
      if (port.portedSha !== undefined) {
        assert.match(port.portedSha, /^[0-9a-f]{40}$/)
        assert.match(port.portedOn ?? '', /^\d{4}-\d{2}-\d{2}$/)
      }
    }
  }
  assert.deepEqual(COMPOSITE_ACTION_PORTS['expose-actions-runtime'], [])
})
