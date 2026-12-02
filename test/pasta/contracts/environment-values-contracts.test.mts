import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import { createEnvProxy } from '../../../packages/pasta/src/env/proxy.mts'
import {
  isErrnoException,
  isError,
  isErrorShim,
} from '../../../packages/pasta/src/errors/predicates.mts'

it('resolves environment aliases while preserving exact-key precedence and symbol isolation', () => {
  const base = {
    Path: '/base/bin',
    HOME: '/base/home',
    EXACT: 'base',
    ONLY_BASE: 'base',
  }
  const overrides = { PATH: '/override/bin', EXACT: 'override' }
  const env = createEnvProxy(base, overrides)
  expect(env.path).toBe('/override/bin')
  expect(env.Path).toBe('/base/bin')
  expect(env.EXACT).toBe('override')
  expect(env.home).toBe('/base/home')
  expect(env.unknown).toBeUndefined()
  expect(env[Symbol.iterator]).toBeUndefined()
  expect('path' in env).toBe(true)
  expect('home' in env).toBe(true)
  expect('ONLY_BASE' in env).toBe(true)
  expect('EXACT' in env).toBe(true)
  expect('unknown' in env).toBe(false)
  expect('TEMP' in env).toBe(false)
  expect(Symbol.iterator in env).toBe(false)
  expect(Object.getOwnPropertyDescriptor(env, Symbol.iterator)).toBeUndefined()
  expect(Object.getOwnPropertyDescriptor(env, 'unknown')).toBeUndefined()
  expect(Object.getOwnPropertyDescriptor(env, 'path')).toEqual({
    configurable: true,
    enumerable: true,
    writable: true,
    value: '/override/bin',
  })
  expect(Object.keys(env).toSorted()).toEqual([
    'EXACT',
    'HOME',
    'ONLY_BASE',
    'PATH',
    'Path',
  ])
  expect(Reflect.set(env, 'NEW_VALUE', 'caller')).toBe(true)
  expect(overrides).toHaveProperty('NEW_VALUE', 'caller')
  expect(Reflect.set(env, Symbol.iterator, 'invalid')).toBe(false)
})

it('supports aliases and key enumeration without an override record', () => {
  const env = createEnvProxy({ Path: '/base/bin', APPDATA: '/base/apps' })
  expect(env.path).toBe('/base/bin')
  expect(env.unlisted).toBeUndefined()
  expect('path' in env).toBe(true)
  expect('missing' in env).toBe(false)
  expect('TEMP' in env).toBe(false)
  expect(Object.keys(env)).toEqual(['Path', 'APPDATA'])
  expect(Reflect.set(env, 'Path', '/changed')).toBe(false)
  expect(env.Path).toBe('/base/bin')
})

it('does not treat arbitrary environment keys as case insensitive', () => {
  const env = createEnvProxy({ CUSTOM: 'value' }, { Other: 'override' })
  expect(env.custom).toBeUndefined()
  expect('other' in env).toBe(false)
  expect(Object.getOwnPropertyDescriptor(env, 'other')).toBeUndefined()
})

it.each([
  { code: 'ENOENT', expected: true },
  { code: 'Z_CUSTOM', expected: true },
  { code: '@INVALID', expected: false },
  { code: '[INVALID', expected: false },
  { code: 'lowercase', expected: false },
  { code: '', expected: false },
  { code: 1, expected: false },
  { code: undefined, expected: false },
])('recognizes actual Error errno shape $code', ({ code, expected }) => {
  expect(isErrnoException(Object.assign(new Error('fixture'), { code }))).toBe(
    expected,
  )
})

it('recognizes cross-realm errors and rejects ordinary values in the public shim', () => {
  const error = runInNewContext('new Error("foreign")')
  expect(isError(error)).toBe(true)
  expect(isErrorShim(error)).toBe(true)
  for (const value of [null, undefined, false, 1, 'error', {}, () => 1]) {
    expect(isErrorShim(value)).toBe(false)
    expect(isErrnoException(value)).toBe(false)
  }
})
