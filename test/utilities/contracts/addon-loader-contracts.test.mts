import process from 'node:process'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  getKeychainAddon,
  loadAddon,
  setKeychainAddon,
} from '../../../catalog/utilities/secrets/addon.mjs'

const state = vi.hoisted(() => ({ require: vi.fn() }))
vi.mock(import('node:module'), async importOriginal => ({
  ...(await importOriginal()),
  createRequire: () => state.require,
}))
beforeEach(() => {
  state.require.mockReset()
  setKeychainAddon(undefined, { probe: true })
})
afterEach(() => {
  setKeychainAddon(undefined)
  vi.unstubAllEnvs()
})

it('uses an explicit provider path and caches the loaded addon instead of probing per read', () => {
  const addon = { get: () => 'fixture secret', set() {}, del() {} }
  vi.stubEnv('SOCKET_KEYCHAIN_ADDON_PATH', '/fixture/keychain.node')
  state.require.mockReturnValue(addon)
  expect(getKeychainAddon()).toBe(addon)
  expect(getKeychainAddon()).toBe(addon)
  expect(state.require.mock.calls).toEqual([['/fixture/keychain.node']])
})

it('tries packaged providers in order and ignores malformed or unavailable providers', () => {
  vi.stubEnv('SOCKET_KEYCHAIN_ADDON_PATH', '')
  const addon = { get: () => 'fixture secret' }
  state.require
    .mockReturnValueOnce({ get: 'wrong shape' })
    .mockReturnValueOnce(null)
    .mockImplementationOnce(() => {
      throw new Error('provider unavailable')
    })
    .mockReturnValueOnce(addon)
  expect(loadAddon()).toBe(addon)
  expect(state.require.mock.calls).toEqual([
    [`@socketsecurity/sockeye-${process.platform}-${process.arch}`],
    ['@socketsecurity/sockeye'],
    [`@socketaddon/keychain-${process.platform}-${process.arch}`],
    ['@socketaddon/keychain'],
  ])
})

it('returns absence when every packaged provider is unavailable', () => {
  vi.stubEnv('SOCKET_KEYCHAIN_ADDON_PATH', '')
  state.require.mockImplementation(() => {
    throw new Error('not installed')
  })
  expect(getKeychainAddon()).toBeUndefined()
  expect(getKeychainAddon()).toBeUndefined()
  expect(state.require).toHaveBeenCalledTimes(4)
})

it('does not fall back to other provider paths after an explicit path fails', () => {
  vi.stubEnv('SOCKET_KEYCHAIN_ADDON_PATH', '/fixture/wrong.node')
  state.require.mockReturnValue(undefined)
  expect(loadAddon()).toBeUndefined()
  expect(state.require.mock.calls).toEqual([['/fixture/wrong.node']])
})
