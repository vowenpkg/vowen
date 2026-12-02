import assert from 'node:assert/strict'
import test from 'node:test'

import {
  PACK_APP_TRIPLET_SET,
  PACK_APP_TRIPLETS,
  PACK_APP_TRIPLETS_DARWIN,
  PACK_APP_TRIPLETS_GLIBC,
  PACK_APP_TRIPLETS_LINUX,
  PACK_APP_TRIPLETS_WIN32,
  isPackAppTriplet,
  parseTripletSegment,
  resolveCurrentTriplet,
  tripletEngineFields,
} from '../../../../.vowen/scripts/util/pack-app-triplets.mts'

test('triplet constants expose expected canonical sets', () => {
  assert.deepEqual(PACK_APP_TRIPLETS, [
    'darwin-arm64',
    'darwin-x64',
    'linux-arm64',
    'linux-arm64-musl',
    'linux-x64',
    'linux-x64-musl',
    'win32-arm64',
    'win32-x64',
  ])
  assert.deepEqual(PACK_APP_TRIPLETS_LINUX, [
    'linux-arm64',
    'linux-arm64-musl',
    'linux-x64',
    'linux-x64-musl',
  ])
  assert.deepEqual(PACK_APP_TRIPLETS_DARWIN, ['darwin-arm64', 'darwin-x64'])
  assert.deepEqual(PACK_APP_TRIPLETS_WIN32, ['win32-arm64', 'win32-x64'])
  assert.deepEqual(PACK_APP_TRIPLETS_GLIBC, [
    'darwin-arm64',
    'darwin-x64',
    'linux-arm64',
    'linux-x64',
    'win32-arm64',
    'win32-x64',
  ])
  assert.equal(PACK_APP_TRIPLET_SET.size, PACK_APP_TRIPLETS.length)
  for (const triplet of PACK_APP_TRIPLETS) {
    assert.equal(PACK_APP_TRIPLET_SET.has(triplet), true)
  }
})

test('isPackAppTriplet validates canonical triplets and rejects non-triplets', () => {
  for (const triplet of PACK_APP_TRIPLETS) {
    assert.equal(isPackAppTriplet(triplet), true)
  }

  assert.equal(isPackAppTriplet(''), false)
  assert.equal(isPackAppTriplet('linux-arm64-glibc'), false)
  assert.equal(isPackAppTriplet('darwin-ia32'), false)
  assert.equal(isPackAppTriplet(null), false)
  assert.equal(isPackAppTriplet(undefined), false)
  assert.equal(isPackAppTriplet(123), false)
  assert.equal(isPackAppTriplet({}), false)
})

test('resolveCurrentTriplet maps supported platform/arch/libc inputs', () => {
  assert.equal(
    resolveCurrentTriplet({ arch: 'arm64', isMusl: false, platform: 'linux' }),
    'linux-arm64',
  )
  assert.equal(
    resolveCurrentTriplet({ arch: 'arm64', isMusl: true, platform: 'linux' }),
    'linux-arm64-musl',
  )
  assert.equal(
    resolveCurrentTriplet({ arch: 'x64', isMusl: false, platform: 'linux' }),
    'linux-x64',
  )
  assert.equal(
    resolveCurrentTriplet({ arch: 'x64', isMusl: true, platform: 'linux' }),
    'linux-x64-musl',
  )
  assert.equal(
    resolveCurrentTriplet({ arch: 'ia32', isMusl: false, platform: 'linux' }),
    undefined,
  )

  assert.equal(
    resolveCurrentTriplet({ arch: 'arm64', isMusl: true, platform: 'darwin' }),
    'darwin-arm64',
  )
  assert.equal(
    resolveCurrentTriplet({ arch: 'x64', isMusl: false, platform: 'darwin' }),
    'darwin-x64',
  )
  assert.equal(
    resolveCurrentTriplet({ arch: 'ia32', isMusl: false, platform: 'darwin' }),
    undefined,
  )

  assert.equal(
    resolveCurrentTriplet({ arch: 'arm64', isMusl: true, platform: 'win32' }),
    'win32-arm64',
  )
  assert.equal(
    resolveCurrentTriplet({ arch: 'x64', isMusl: false, platform: 'win32' }),
    'win32-x64',
  )
  assert.equal(
    resolveCurrentTriplet({ arch: 'ia32', isMusl: false, platform: 'win32' }),
    undefined,
  )

  assert.equal(
    resolveCurrentTriplet({ arch: 'x64', isMusl: false, platform: 'sunos' }),
    undefined,
  )
})

test('parseTripletSegment matches longest suffix or bare triplet', () => {
  for (const triplet of PACK_APP_TRIPLETS) {
    assert.equal(parseTripletSegment(triplet), triplet)
    assert.equal(parseTripletSegment(`@scope/pkg-${triplet}`), triplet)
  }

  assert.equal(
    parseTripletSegment('acorn-linux-arm64-musl'),
    'linux-arm64-musl',
  )
  assert.equal(parseTripletSegment('acorn-linux-x64-musl'), 'linux-x64-musl')
  assert.equal(parseTripletSegment('stuie-yoga-darwin-arm64'), 'darwin-arm64')

  assert.equal(parseTripletSegment(''), undefined)
  assert.equal(parseTripletSegment('acorn-wasm'), undefined)
  assert.equal(parseTripletSegment('darwin-arm64-extra'), undefined)
  assert.equal(parseTripletSegment('pkg_linux-x64'), undefined)
})

test('tripletEngineFields returns os, cpu, and libc restrictions per triplet', () => {
  assert.deepEqual(tripletEngineFields('darwin-arm64'), {
    cpu: ['arm64'],
    os: ['darwin'],
  })
  assert.deepEqual(tripletEngineFields('darwin-x64'), {
    cpu: ['x64'],
    os: ['darwin'],
  })
  assert.deepEqual(tripletEngineFields('linux-arm64'), {
    cpu: ['arm64'],
    libc: ['glibc'],
    os: ['linux'],
  })
  assert.deepEqual(tripletEngineFields('linux-arm64-musl'), {
    cpu: ['arm64'],
    libc: ['musl'],
    os: ['linux'],
  })
  assert.deepEqual(tripletEngineFields('linux-x64'), {
    cpu: ['x64'],
    libc: ['glibc'],
    os: ['linux'],
  })
  assert.deepEqual(tripletEngineFields('linux-x64-musl'), {
    cpu: ['x64'],
    libc: ['musl'],
    os: ['linux'],
  })
  assert.deepEqual(tripletEngineFields('win32-arm64'), {
    cpu: ['arm64'],
    os: ['win32'],
  })
  assert.deepEqual(tripletEngineFields('win32-x64'), {
    cpu: ['x64'],
    os: ['win32'],
  })
})
