import { describe, expect, it } from 'vitest'

import { expandNapiFamily } from '../../../../../scripts/vowen/registry/npm/placeholder.mts'

describe('expandNapiFamily', () => {
  it('expands a scoped meta-selector into the meta + 5 keel-default platform packages', () => {
    const family = expandNapiFamily('@fleet/ajar')
    expect(family).toEqual([
      '@fleet/ajar',
      '@fleet/ajar.node-darwin-arm64',
      '@fleet/ajar.node-darwin-x64',
      '@fleet/ajar.node-linux-arm64-gnu',
      '@fleet/ajar.node-linux-x64-gnu',
      '@fleet/ajar.node-win32-x64-msvc',
    ])
  })

  it('expands an unscoped meta-selector the same way', () => {
    const family = expandNapiFamily('decmpfs')
    expect(family?.[0]).toBe('decmpfs')
    expect(family).toHaveLength(6)
    expect(
      family?.every((n, i) => i === 0 || n.startsWith('decmpfs.node-')),
    ).toBe(true)
  })

  it('refuses a name that already carries a .node platform token', () => {
    expect(expandNapiFamily('@fleet/ajar.node-darwin-arm64')).toBe(
      undefined,
    )
  })

  it('refuses .exe and .wasm implementation names', () => {
    expect(expandNapiFamily('@fleet/cli.exe.darwin-arm64')).toBe(
      undefined,
    )
    expect(expandNapiFamily('@ultrathink/acorn.wasm')).toBe(undefined)
  })

  it('allows dots that are part of the base name rather than a target token', () => {
    const family = expandNapiFamily('@fleet/node.js-helper')
    expect(family?.[0]).toBe('@fleet/node.js-helper')
    expect(family).toHaveLength(6)
  })
})
