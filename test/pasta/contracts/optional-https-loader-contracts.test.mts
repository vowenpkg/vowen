import { beforeEach, expect, it, vi } from 'vitest'
const provider = vi.hoisted(() => ({
  available: false,
  probe: vi.fn(),
  require: vi.fn(),
}))
vi.mock(import('../../../packages/pasta/src/node/module.mts'), () => ({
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

it('caches an absent optional HTTPS provider without attempting to require it', async () => {
  const subject = await import('../../../packages/pasta/src/exe/smol/https.mts')
  expect(subject.getSmolHttps()).toBeUndefined()
  provider.available = true
  expect(subject.getSmolHttps()).toBeUndefined()
  expect(provider.probe.mock.calls).toEqual([['node:smol-https']])
  expect(provider.require).not.toHaveBeenCalled()
})

it('returns and memoizes the exact supplied optional provider identity', async () => {
  const capability = { serve: vi.fn() }
  provider.available = true
  provider.require.mockReturnValue(capability)
  const subject = await import('../../../packages/pasta/src/exe/smol/https.mts')
  expect(subject.getSmolHttps()).toBe(capability)
  expect(subject.getSmolHttps()).toBe(capability)
  expect(provider.require.mock.calls).toEqual([['node:smol-https']])
  expect(capability.serve).not.toHaveBeenCalled()
})
