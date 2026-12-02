import assert from 'node:assert/strict'
import test from 'node:test'

import {
  NAPI_TARGET_SET,
  NAPI_TARGETS,
  NAPI_TARGETS_DEFAULT,
  RUST_TRIPLE_TO_NAPI_TARGET,
  isNapiTarget,
  napiTargetEngineFields,
  parseNapiTargetSegment,
  resolveCurrentNapiTarget,
} from '../../../../.vowen/scripts/util/napi-targets.mts'
import type {
  NapiNativeTarget,
  NapiTarget,
} from '../../../../.vowen/scripts/util/napi-targets.mts'

test('NAPI_TARGETS, NAPI_TARGETS_DEFAULT, NAPI_TARGET_SET, and RUST_TRIPLE_TO_NAPI_TARGET are consistent', () => {
  assert.deepEqual(NAPI_TARGETS, [
    'darwin-arm64',
    'darwin-x64',
    'linux-arm64-gnu',
    'linux-arm64-musl',
    'linux-x64-gnu',
    'linux-x64-musl',
    'wasm32-wasi',
    'win32-arm64-msvc',
    'win32-x64-msvc',
  ])

  // Verify ASCII order.
  for (let i = 1; i < NAPI_TARGETS.length; i += 1) {
    assert.ok(NAPI_TARGETS[i - 1]! < NAPI_TARGETS[i]!)
  }

  assert.deepEqual(NAPI_TARGETS_DEFAULT, [
    'darwin-arm64',
    'darwin-x64',
    'linux-arm64-gnu',
    'linux-x64-gnu',
    'win32-x64-msvc',
  ])

  assert.equal(NAPI_TARGET_SET.size, NAPI_TARGETS.length)
  for (const target of NAPI_TARGETS) {
    assert.equal(NAPI_TARGET_SET.has(target), true)
  }

  assert.deepEqual(RUST_TRIPLE_TO_NAPI_TARGET, {
    'aarch64-apple-darwin': 'darwin-arm64',
    'aarch64-pc-windows-msvc': 'win32-arm64-msvc',
    'aarch64-unknown-linux-gnu': 'linux-arm64-gnu',
    'aarch64-unknown-linux-musl': 'linux-arm64-musl',
    'wasm32-wasip1-threads': 'wasm32-wasi',
    'x86_64-apple-darwin': 'darwin-x64',
    'x86_64-pc-windows-msvc': 'win32-x64-msvc',
    'x86_64-unknown-linux-gnu': 'linux-x64-gnu',
    'x86_64-unknown-linux-musl': 'linux-x64-musl',
  })
  assert.deepEqual(
    new Set(Object.values(RUST_TRIPLE_TO_NAPI_TARGET)),
    NAPI_TARGET_SET,
  )
})

test('isNapiTarget validates canonical targets and rejects invalid inputs', () => {
  for (const target of NAPI_TARGETS) {
    assert.equal(isNapiTarget(target), true)
  }

  for (const invalid of [
    '',
    'linux-x64',
    'linux-arm64',
    'win32-x64',
    'win32-arm64',
    'darwin-arm64-gnu',
    'freebsd-x64',
    null,
    undefined,
    42,
    {},
    ['darwin-arm64'],
  ]) {
    assert.equal(isNapiTarget(invalid), false)
  }
})

test('resolveCurrentNapiTarget maps platform, arch, and isMusl inputs', () => {
  const cases: Array<{
    arch: string
    expected: NapiNativeTarget | undefined
    isMusl: boolean
    platform: NodeJS.Platform
  }> = [
    {
      arch: 'arm64',
      expected: 'linux-arm64-gnu',
      isMusl: false,
      platform: 'linux',
    },
    {
      arch: 'arm64',
      expected: 'linux-arm64-musl',
      isMusl: true,
      platform: 'linux',
    },
    {
      arch: 'x64',
      expected: 'linux-x64-gnu',
      isMusl: false,
      platform: 'linux',
    },
    {
      arch: 'x64',
      expected: 'linux-x64-musl',
      isMusl: true,
      platform: 'linux',
    },
    { arch: 'ia32', expected: undefined, isMusl: false, platform: 'linux' },
    {
      arch: 'arm64',
      expected: 'darwin-arm64',
      isMusl: false,
      platform: 'darwin',
    },
    {
      arch: 'arm64',
      expected: 'darwin-arm64',
      isMusl: true,
      platform: 'darwin',
    },
    { arch: 'x64', expected: 'darwin-x64', isMusl: false, platform: 'darwin' },
    { arch: 'ia32', expected: undefined, isMusl: false, platform: 'darwin' },
    {
      arch: 'arm64',
      expected: 'win32-arm64-msvc',
      isMusl: false,
      platform: 'win32',
    },
    {
      arch: 'arm64',
      expected: 'win32-arm64-msvc',
      isMusl: true,
      platform: 'win32',
    },
    {
      arch: 'x64',
      expected: 'win32-x64-msvc',
      isMusl: false,
      platform: 'win32',
    },
    { arch: 'ia32', expected: undefined, isMusl: false, platform: 'win32' },
    { arch: 'x64', expected: undefined, isMusl: false, platform: 'freebsd' },
    { arch: 'x64', expected: undefined, isMusl: false, platform: 'sunos' },
  ]

  for (const { arch, expected, isMusl, platform } of cases) {
    assert.equal(resolveCurrentNapiTarget({ arch, isMusl, platform }), expected)
  }
})

test('parseNapiTargetSegment parses exact and hyphen-prefixed targets', () => {
  for (const target of NAPI_TARGETS) {
    assert.equal(parseNapiTargetSegment(target), target)
    assert.equal(parseNapiTargetSegment(`acorn-${target}`), target)
    assert.equal(parseNapiTargetSegment(`@vowen-addon/pkg-${target}`), target)
  }

  for (const nonMatching of [
    '',
    'acorn-linux-x64',
    'acorn-linux-arm64',
    'acorn-win32-x64',
    'acorn-wasm',
    'acorn_linux-x64-gnu',
    'linux-x64-gnu-extra',
  ]) {
    assert.equal(parseNapiTargetSegment(nonMatching), undefined)
  }
})

test('napiTargetEngineFields returns os, cpu, and optional libc for every native target', () => {
  const expected: Record<
    NapiNativeTarget,
    ReturnType<typeof napiTargetEngineFields>
  > = {
    'darwin-arm64': { cpu: ['arm64'], os: ['darwin'] },
    'darwin-x64': { cpu: ['x64'], os: ['darwin'] },
    'linux-arm64-gnu': { cpu: ['arm64'], libc: ['glibc'], os: ['linux'] },
    'linux-arm64-musl': { cpu: ['arm64'], libc: ['musl'], os: ['linux'] },
    'linux-x64-gnu': { cpu: ['x64'], libc: ['glibc'], os: ['linux'] },
    'linux-x64-musl': { cpu: ['x64'], libc: ['musl'], os: ['linux'] },
    'win32-arm64-msvc': { cpu: ['arm64'], os: ['win32'] },
    'win32-x64-msvc': { cpu: ['x64'], os: ['win32'] },
  }

  const nativeTargets = NAPI_TARGETS.filter(
    (target): target is Exclude<NapiTarget, 'wasm32-wasi'> =>
      target !== 'wasm32-wasi',
  )

  for (const target of nativeTargets) {
    assert.deepEqual(napiTargetEngineFields(target), expected[target])
  }
})
