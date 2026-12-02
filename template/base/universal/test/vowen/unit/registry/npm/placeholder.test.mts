import { describe, expect, it } from 'vitest'

import { expandNapiFamilyForTargets } from '../../../../../../../../.vowen/scripts/registry/npm/napi-family.mts'

const NAPI_TARGETS_DEFAULT = [
  'darwin-arm64',
  'darwin-x64',
  'linux-arm64-gnu',
  'linux-x64-gnu',
  'win32-x64-msvc',
]

describe('expandNapiFamily', () => {
  it('expands a scoped meta-selector into the meta + 5 vowen-default platform packages', () => {
    const family = expandNapiFamilyForTargets(
      '@example/ajar',
      NAPI_TARGETS_DEFAULT,
    )
    expect(family).toEqual([
      '@example/ajar',
      '@example/ajar.node-darwin-arm64',
      '@example/ajar.node-darwin-x64',
      '@example/ajar.node-linux-arm64-gnu',
      '@example/ajar.node-linux-x64-gnu',
      '@example/ajar.node-win32-x64-msvc',
    ])
  })

  it('expands an unscoped meta-selector the same way', () => {
    const family = expandNapiFamilyForTargets('decmpfs', NAPI_TARGETS_DEFAULT)
    expect(family?.[0]).toBe('decmpfs')
    expect(family).toHaveLength(6)
    expect(
      family?.every((n, i) => i === 0 || n.startsWith('decmpfs.node-')),
    ).toBe(true)
  })

  it('refuses a name that already carries a .node platform token', () => {
    expect(
      expandNapiFamilyForTargets(
        '@example/ajar.node-darwin-arm64',
        NAPI_TARGETS_DEFAULT,
      ),
    ).toBe(undefined)
  })

  it('refuses .exe and .wasm implementation names', () => {
    expect(
      expandNapiFamilyForTargets(
        '@example/cli.exe.darwin-arm64',
        NAPI_TARGETS_DEFAULT,
      ),
    ).toBe(undefined)
    expect(
      expandNapiFamilyForTargets(
        '@ultrathink/acorn.wasm',
        NAPI_TARGETS_DEFAULT,
      ),
    ).toBe(undefined)
  })

  it('allows dots that are part of the base name rather than a target token', () => {
    const family = expandNapiFamilyForTargets(
      '@example/node.js-helper',
      NAPI_TARGETS_DEFAULT,
    )
    expect(family?.[0]).toBe('@example/node.js-helper')
    expect(family).toHaveLength(6)
  })
})
