import { beforeEach, expect, it, vi } from 'vitest'
const provider = vi.hoisted(() => ({
  available: false,
  probe: vi.fn(),
  require: vi.fn(),
}))
vi.mock(import('../../../catalog/utilities/node/module.mjs'), () => ({
  isNodeBuiltin: (name: string) => {
    provider.probe(name)
    return provider.available
  },
  requireBuiltin: provider.require,
}))
beforeEach(() => {
  provider.available = false
  provider.probe.mockClear()
  provider.require.mockReset()
  vi.resetModules()
})

// These tests cover loader selection/caching; they do not execute a native binding.
it.each([
  {
    builtin: 'node:smol-util',
    method: 'getSmolUtil',
    load: () => import('../../../catalog/utilities/exe/smol/detect.mjs'),
  },
  {
    builtin: 'node:smol-http',
    method: 'getSmolHttp',
    load: () => import('../../../catalog/utilities/exe/smol/http.mjs'),
  },
  {
    builtin: 'node:smol-manifest',
    method: 'getSmolManifest',
    load: () => import('../../../catalog/utilities/exe/smol/manifest.mjs'),
  },
  {
    builtin: 'node:smol-path',
    method: 'getSmolPath',
    load: () => import('../../../catalog/utilities/exe/smol/path.mjs'),
  },
  {
    builtin: 'node:smol-primordial',
    method: 'getSmolPrimordial',
    load: () => import('../../../catalog/utilities/exe/smol/primordial.mjs'),
  },
  {
    builtin: 'node:smol-purl',
    method: 'getSmolPurl',
    load: () => import('../../../catalog/utilities/exe/smol/purl.mjs'),
  },
  {
    builtin: 'node:smol-versions',
    method: 'getSmolVersions',
    load: () => import('../../../catalog/utilities/exe/smol/versions.mjs'),
  },
])(
  'memoizes absent and supplied $builtin loader capabilities',
  async ({ builtin, method, load }) => {
    const absent = await load()
    expect(absent[method]()).toBeUndefined()
    provider.available = true
    expect(absent[method]()).toBeUndefined()
    expect(provider.probe.mock.calls).toEqual([[builtin]])
    expect(provider.require).not.toHaveBeenCalled()
    vi.resetModules()
    provider.probe.mockClear()
    const capability = { name: builtin }
    provider.require.mockReturnValue(capability)
    const present = await load()
    expect(present[method]()).toBe(capability)
    expect(present[method]()).toBe(capability)
    expect(provider.probe.mock.calls).toEqual([[builtin]])
    expect(provider.require.mock.calls).toEqual([[builtin]])
  },
)

it('calls a supplied VFS binding once with its receiver and memoizes the mounted instance', async () => {
  provider.available = true
  const mounted = { name: 'caller-mounted-instance' }
  const binding = {
    getSmolVfs: vi.fn(function () {
      expect(this).toBe(binding)
      return mounted
    }),
  }
  provider.require.mockReturnValue(binding)
  const { getSmolVfs } =
    await import('../../../catalog/utilities/exe/smol/vfs.mjs')
  expect(getSmolVfs()).toBe(mounted)
  expect(getSmolVfs()).toBe(mounted)
  expect(binding.getSmolVfs).toHaveBeenCalledOnce()
  expect(provider.require.mock.calls).toEqual([['node:smol-vfs']])
})

it('memoizes a supplied VFS binding with no mounted payload', async () => {
  provider.available = true
  const get = vi.fn(() => undefined)
  provider.require.mockReturnValue({ getSmolVfs: get })
  const { getSmolVfs } =
    await import('../../../catalog/utilities/exe/smol/vfs.mjs')
  expect(getSmolVfs()).toBeUndefined()
  expect(getSmolVfs()).toBeUndefined()
  expect(get).toHaveBeenCalledOnce()
})
