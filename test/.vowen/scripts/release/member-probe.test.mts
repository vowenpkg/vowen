import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type { RegistryLatestRead } from '../../../../.vowen/scripts/lib/release-anchor.mts'
import type { AttestationRead } from '../../../../.vowen/scripts/registry/npm/provenance.mts'

interface SpawnCall {
  args: readonly string[]
  command: string
}

interface ProbeMockState {
  attestationImpl: (name: string, version: string) => Promise<AttestationRead>
  cargoLatestImpl: (name: string) => Promise<RegistryLatestRead>
  crateShaImpl: (
    name: string,
    options?: { version?: string | undefined },
  ) => Promise<{ sha: string } | undefined>
  npmGitHeadImpl: (name: string) => Promise<{
    reachable: boolean
    sha?: string | undefined
    version?: string | undefined
  }>
  npmLatestImpl: (name: string) => Promise<RegistryLatestRead>
  spawnCalls: SpawnCall[]
  spawnImpl: (
    command: string,
    args: readonly string[],
  ) => Promise<{ stdout?: string | undefined }>
}

const MOCK_KEY = Symbol.for('vowen.test.releaseMemberProbeMocks')
const mockState: ProbeMockState = {
  attestationImpl: async () => ({ detail: 'none', kind: 'unprovenanced' }),
  cargoLatestImpl: async () => ({ latest: undefined, reachable: true }),
  crateShaImpl: async () => undefined,
  npmGitHeadImpl: async () => ({ reachable: false }),
  npmLatestImpl: async () => ({ latest: undefined, reachable: true }),
  spawnCalls: [],
  spawnImpl: async () => ({ stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:member-probe-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseMemberProbeMocks')]
          export async function spawn(command, args) {
            state.spawnCalls.push({ command, args })
            return state.spawnImpl(command, args)
          }
        `,
      }
    }
    if (url === 'mock:member-probe-crate-sha') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseMemberProbeMocks')]
          export async function resolveCrateReleaseSha(name, options) {
            return state.crateShaImpl(name, options)
          }
        `,
      }
    }
    if (url === 'mock:member-probe-cargo-registry') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseMemberProbeMocks')]
          export async function fetchPublishedVersionChecked(name) {
            return state.cargoLatestImpl(name)
          }
        `,
      }
    }
    if (url === 'mock:member-probe-npm-registry') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseMemberProbeMocks')]
          export async function fetchLatestGitHead(name) {
            return state.npmGitHeadImpl(name)
          }
          export async function fetchLatestPublishedVersionChecked(name) {
            return state.npmLatestImpl(name)
          }
        `,
      }
    }
    if (url === 'mock:member-probe-npm-provenance') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseMemberProbeMocks')]
          export async function fetchAttestedGitSource(name, version) {
            return state.attestationImpl(name, version)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/release/member-probe.mts')
    ) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:member-probe-child-process' }
      }
      if (specifier === '../crate-release-sha.mts') {
        return { shortCircuit: true, url: 'mock:member-probe-crate-sha' }
      }
      if (specifier === '../registry/cargo/registry.mts') {
        return { shortCircuit: true, url: 'mock:member-probe-cargo-registry' }
      }
      if (specifier === '../registry/npm/registry.mts') {
        return { shortCircuit: true, url: 'mock:member-probe-npm-registry' }
      }
      if (specifier === '../registry/npm/provenance.mts') {
        return { shortCircuit: true, url: 'mock:member-probe-npm-provenance' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  combineReleaseStates,
  crateNamesFromCargoManifest,
  isReleasedVersion,
  listMemberRepoDirs,
  memberRepoSlug,
  npmPackageNameFromManifest,
  probeCrateArtifactRelease,
  probeMemberRelease,
  probeMemberReleaseSources,
  probeNpmArtifactRelease,
  readMemberRepoFile,
  readMemberRepoRevision,
  verifyFrozenZoneReachable,
} = await import('../../../../.vowen/scripts/release/member-probe.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks() {
  mockState.spawnCalls.length = 0
  mockState.spawnImpl = async () => ({ stdout: '' })
  mockState.npmLatestImpl = async () => ({ latest: undefined, reachable: true })
  mockState.npmGitHeadImpl = async () => ({ reachable: false })
  mockState.attestationImpl = async () => ({
    detail: 'none',
    kind: 'unprovenanced',
  })
  mockState.cargoLatestImpl = async () => ({
    latest: undefined,
    reachable: true,
  })
  mockState.crateShaImpl = async () => undefined
}

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const SHA_UPPER = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01'

function encode(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64')
}

test('memberRepoSlug defaults missing owner to home org', () => {
  assert.equal(memberRepoSlug({ name: 'demo' }), 'example-org/demo')
  assert.equal(
    memberRepoSlug({ name: 'demo', owner: 'custom-org' }),
    'custom-org/demo',
  )
})

test('npmPackageNameFromManifest handles valid, private, nameless, and invalid JSON', () => {
  assert.equal(npmPackageNameFromManifest('{"name":"pkg-a"}'), 'pkg-a')
  assert.equal(
    npmPackageNameFromManifest('{"name":"pkg-a","private":true}'),
    undefined,
  )
  assert.equal(npmPackageNameFromManifest('{"name":""}'), undefined)
  assert.equal(npmPackageNameFromManifest('{"name":123}'), undefined)
  assert.equal(npmPackageNameFromManifest('{not json'), undefined)
})

test('crateNamesFromCargoManifest parses [package] and ignores non-publishable or nested tables', () => {
  assert.deepEqual(
    crateNamesFromCargoManifest(`
[workspace]
members = ["crates/a"]

[package]
name = "my-crate"
version = "0.1.0"

[[bin]]
name = "my-bin"
path = "src/main.rs"
`),
    ['my-crate'],
  )
  assert.deepEqual(
    crateNamesFromCargoManifest(`
[package]
name = "private-crate"
publish = false
`),
    [],
  )
  assert.deepEqual(
    crateNamesFromCargoManifest(`
[package]
name.workspace = true
`),
    [],
  )
  assert.deepEqual(
    crateNamesFromCargoManifest(`
[workspace]
members = ["crates/a"]
`),
    [],
  )
})

test('isReleasedVersion excludes undefined and placeholder version 0.0.0', () => {
  assert.equal(isReleasedVersion(undefined), false)
  assert.equal(isReleasedVersion('0.0.0'), false)
  assert.equal(isReleasedVersion('0.0.1'), true)
})

test('verifyFrozenZoneReachable handles repo read, compare read, reachable, and orphaned', async () => {
  resetMocks()
  mockState.spawnImpl = async () => ({ stdout: '' })
  assert.equal(
    await verifyFrozenZoneReachable({ name: 'repo' }, SHA_A),
    'unverified',
  )

  mockState.spawnImpl = async (_cmd, args) => {
    if (args[1] === 'repos/example-org/repo') {
      return { stdout: 'main\n' }
    }
    return { stdout: '' }
  }
  assert.equal(
    await verifyFrozenZoneReachable({ name: 'repo' }, SHA_A),
    'unverified',
  )

  mockState.spawnImpl = async (_cmd, args) => {
    if (args[1] === 'repos/example-org/repo') {
      return { stdout: 'main\n' }
    }
    return { stdout: 'behind\n' }
  }
  assert.equal(
    await verifyFrozenZoneReachable({ name: 'repo' }, SHA_A),
    'reachable',
  )

  mockState.spawnImpl = async (_cmd, args) => {
    if (args[1] === 'repos/example-org/repo') {
      return { stdout: 'main\n' }
    }
    return { stdout: 'identical\n' }
  }
  assert.equal(
    await verifyFrozenZoneReachable({ name: 'repo' }, SHA_A),
    'reachable',
  )

  mockState.spawnImpl = async (_cmd, args) => {
    if (args[1] === 'repos/example-org/repo') {
      return { stdout: 'main\n' }
    }
    return { stdout: 'diverged\n' }
  }
  assert.equal(
    await verifyFrozenZoneReachable({ name: 'repo' }, SHA_A),
    'orphaned',
  )
})

test('readMemberRepoRevision handles valid SHA, invalid SHA, and gh error', async () => {
  resetMocks()
  mockState.spawnImpl = async () => ({ stdout: `${SHA_UPPER}\n` })
  assert.deepEqual(await readMemberRepoRevision({ name: 'repo' }), {
    revision: SHA_UPPER,
  })

  mockState.spawnImpl = async () => ({ stdout: 'not-a-sha\n' })
  assert.deepEqual(await readMemberRepoRevision({ name: 'repo' }), {
    reason: 'could not resolve example-org/repo revision: invalid commit SHA',
  })

  mockState.spawnImpl = async () => {
    const err = new Error('boom')
    Object.assign(err, { stderr: '\n  \n  rate limit exceeded\nsecond line' })
    throw err
  }
  assert.deepEqual(await readMemberRepoRevision({ name: 'repo' }), {
    reason: 'could not resolve example-org/repo revision: rate limit exceeded',
  })

  mockState.spawnImpl = async () => {
    throw '   \n\n  '
  }
  assert.deepEqual(await readMemberRepoRevision({ name: 'repo' }), {
    reason: 'could not resolve example-org/repo revision: no output',
  })
})

test('readMemberRepoFile handles found, absent, empty content, ref option, and error', async () => {
  resetMocks()
  mockState.spawnImpl = async () => ({ stdout: `${encode('hello')}\n` })
  assert.deepEqual(
    await readMemberRepoFile({ name: 'repo' }, 'package.json', {
      revision: SHA_A,
    }),
    { status: 'found', text: 'hello' },
  )
  assert.equal(
    mockState.spawnCalls[0]?.args[1],
    `repos/example-org/repo/contents/package.json?ref=${SHA_A}`,
  )

  mockState.spawnImpl = async () => ({ stdout: '  \n' })
  assert.deepEqual(await readMemberRepoFile({ name: 'repo' }, 'package.json'), {
    reason: 'example-org/repo/package.json returned no content',
    status: 'error',
  })

  mockState.spawnImpl = async () => {
    throw new Error('gh: HTTP 404 Not Found')
  }
  assert.deepEqual(await readMemberRepoFile({ name: 'repo' }, 'package.json'), {
    status: 'absent',
  })

  mockState.spawnImpl = async () => {
    throw new Error('network timeout')
  }
  assert.deepEqual(await readMemberRepoFile({ name: 'repo' }, 'package.json'), {
    reason: 'could not read example-org/repo/package.json: network timeout',
    status: 'error',
  })

  mockState.spawnImpl = async () => ({ stdout: undefined })
  assert.deepEqual(await readMemberRepoFile({ name: 'repo' }, 'package.json'), {
    reason: 'example-org/repo/package.json returned no content',
    status: 'error',
  })
})

test('listMemberRepoDirs handles found, absent, and error', async () => {
  resetMocks()
  mockState.spawnImpl = async () => ({ stdout: 'pkg-a\n\n pkg-b \n' })
  assert.deepEqual(await listMemberRepoDirs({ name: 'repo' }, 'packages'), {
    names: ['pkg-a', 'pkg-b'],
    status: 'found',
  })

  mockState.spawnImpl = async () => {
    throw Object.assign(new Error('failed'), {
      stderr: '{"status": "404"}',
    })
  }
  assert.deepEqual(await listMemberRepoDirs({ name: 'repo' }, 'packages'), {
    names: [],
    status: 'absent',
  })

  mockState.spawnImpl = async () => {
    throw new Error('api unavailable')
  }
  assert.deepEqual(await listMemberRepoDirs({ name: 'repo' }, 'packages'), {
    names: [],
    reason: 'could not list example-org/repo/packages: api unavailable',
    status: 'error',
  })
})

test('probeNpmArtifactRelease covers unreachable, unreleased, gitHead, and provenance fallbacks', async () => {
  resetMocks()
  mockState.npmLatestImpl = async () => ({ reachable: false })
  assert.deepEqual(await probeNpmArtifactRelease('pkg'), {
    artifact: 'pkg',
    reason: 'the npm registry could not be consulted for pkg',
    registry: 'npm',
    verdict: 'unverified',
  })

  mockState.npmLatestImpl = async () => ({ latest: '0.0.0', reachable: true })
  assert.deepEqual(await probeNpmArtifactRelease('pkg'), {
    artifact: 'pkg',
    registry: 'npm',
    verdict: 'unreleased',
    version: '0.0.0',
  })

  mockState.npmLatestImpl = async () => ({ latest: '1.2.3', reachable: true })
  mockState.npmGitHeadImpl = async () => ({
    reachable: true,
    sha: SHA_UPPER,
    version: '1.2.3',
  })
  assert.deepEqual(await probeNpmArtifactRelease('pkg'), {
    anchorSha: SHA_UPPER.toLowerCase(),
    artifact: 'pkg',
    registry: 'npm',
    verdict: 'released',
    version: '1.2.3',
  })

  mockState.npmGitHeadImpl = async () => {
    throw new Error('gitHead error')
  }
  assert.deepEqual(await probeNpmArtifactRelease('pkg'), {
    anchorSha: undefined,
    artifact: 'pkg',
    registry: 'npm',
    verdict: 'released',
    version: '1.2.3',
  })

  mockState.npmGitHeadImpl = async () => ({
    reachable: true,
    sha: SHA_A,
    version: '1.0.0',
  })
  mockState.attestationImpl = async () => ({
    kind: 'attested',
    source: {
      gitCommit: SHA_UPPER,
      uri: 'git+https://github.com/example-org/repo.git@refs/tags/v1.2.3',
    },
  })
  assert.deepEqual(
    await probeNpmArtifactRelease('pkg', {
      sourceRepository: 'example-org/repo',
    }),
    {
      anchorSha: SHA_UPPER.toLowerCase(),
      artifact: 'pkg',
      registry: 'npm',
      verdict: 'released',
      version: '1.2.3',
    },
  )

  mockState.attestationImpl = async () => ({
    kind: 'attested',
    source: {
      gitCommit: SHA_A,
      uri: 'git+https://github.com/OtherOrg/repo@refs/heads/main',
    },
  })
  assert.equal(
    (
      await probeNpmArtifactRelease('pkg', {
        sourceRepository: 'example-org/repo',
      })
    ).anchorSha,
    undefined,
  )

  mockState.attestationImpl = async () => ({
    kind: 'attested',
    source: {
      gitCommit: SHA_A,
      uri: 'not-a-valid-url',
    },
  })
  assert.equal(
    (
      await probeNpmArtifactRelease('pkg', {
        sourceRepository: 'example-org/repo',
      })
    ).anchorSha,
    undefined,
  )

  mockState.attestationImpl = async () => ({
    kind: 'attested',
    source: {
      gitCommit: SHA_A,
      uri: undefined,
    },
  })
  assert.equal(
    (
      await probeNpmArtifactRelease('pkg', {
        sourceRepository: 'example-org/repo',
      })
    ).anchorSha,
    undefined,
  )

  mockState.attestationImpl = async () => ({
    detail: '404',
    kind: 'unprovenanced',
  })
  assert.equal(
    (
      await probeNpmArtifactRelease('pkg', {
        sourceRepository: 'example-org/repo',
      })
    ).anchorSha,
    undefined,
  )

  mockState.attestationImpl = async () => {
    throw new Error('attestation read failed')
  }
  assert.equal(
    (
      await probeNpmArtifactRelease('pkg', {
        sourceRepository: 'example-org/repo',
      })
    ).anchorSha,
    undefined,
  )
})

test('probeCrateArtifactRelease covers unreachable, unreleased, released, and error fallback', async () => {
  resetMocks()
  mockState.cargoLatestImpl = async () => ({ reachable: false })
  assert.deepEqual(await probeCrateArtifactRelease('crate-a'), {
    artifact: 'crate-a',
    reason: 'crates.io could not be consulted for crate-a',
    registry: 'crates.io',
    verdict: 'unverified',
  })

  mockState.cargoLatestImpl = async () => ({
    latest: undefined,
    reachable: true,
  })
  assert.deepEqual(await probeCrateArtifactRelease('crate-a'), {
    artifact: 'crate-a',
    registry: 'crates.io',
    verdict: 'unreleased',
    version: undefined,
  })

  mockState.cargoLatestImpl = async () => ({ latest: '0.5.0', reachable: true })
  mockState.crateShaImpl = async () => ({ sha: SHA_B })
  assert.deepEqual(await probeCrateArtifactRelease('crate-a'), {
    anchorSha: SHA_B,
    artifact: 'crate-a',
    registry: 'crates.io',
    verdict: 'released',
    version: '0.5.0',
  })

  mockState.crateShaImpl = async () => {
    throw new Error('tar corrupt')
  }
  assert.deepEqual(await probeCrateArtifactRelease('crate-a'), {
    anchorSha: undefined,
    artifact: 'crate-a',
    registry: 'crates.io',
    verdict: 'released',
    version: '0.5.0',
  })
})

test('combineReleaseStates prioritizes released > unverified > unreleased and handles empty', () => {
  const released = { artifact: 'a', verdict: 'released' as const }
  const unverified = { reason: 'err', verdict: 'unverified' as const }
  const unreleased = { artifact: 'b', verdict: 'unreleased' as const }

  assert.equal(
    combineReleaseStates([unreleased, unverified, released]),
    released,
  )
  assert.equal(combineReleaseStates([unreleased, unverified]), unverified)
  assert.deepEqual(combineReleaseStates([unreleased]), {
    verdict: 'unreleased',
  })
  assert.deepEqual(combineReleaseStates([]), {
    reason:
      'no publishable npm package or crate was named by its root, packages/*, or crates/* manifests',
    verdict: 'unverified',
  })
})

test('probeMemberRelease short-circuits on npm, falls back to cargo, and handles workspace errors', async () => {
  resetMocks()
  mockState.spawnImpl = async (_cmd, args) => {
    const apiPath = args[1]!
    if (apiPath === 'repos/example-org/repo/contents/package.json') {
      return { stdout: encode('{"name":"pkg-root"}') }
    }
    throw new Error('HTTP 404')
  }
  mockState.npmLatestImpl = async () => ({ latest: '1.0.0', reachable: true })
  mockState.npmGitHeadImpl = async () => ({
    reachable: true,
    sha: SHA_A,
    version: '1.0.0',
  })
  const npmRes = await probeMemberRelease({ name: 'repo' })
  assert.equal(npmRes.verdict, 'released')
  assert.equal(npmRes.artifact, 'pkg-root')

  resetMocks()
  mockState.spawnImpl = async (_cmd, args) => {
    const apiPath = args[1]!
    if (apiPath === 'repos/example-org/repo/contents/package.json') {
      return { stdout: encode('{"private":true}') }
    }
    if (apiPath === 'repos/example-org/repo/contents/.config/repo/vowen.json') {
      return {
        stdout: encode(
          JSON.stringify({ release: { publishedPackages: ['extra-pkg', ''] } }),
        ),
      }
    }
    if (apiPath === 'repos/example-org/repo/contents/crates') {
      return { stdout: 'core\n' }
    }
    if (apiPath === 'repos/example-org/repo/contents/crates/core/Cargo.toml') {
      return { stdout: encode('[package]\nname = "core-crate"\n') }
    }
    throw new Error('HTTP 404')
  }
  mockState.npmLatestImpl = async () => ({
    latest: undefined,
    reachable: true,
  })
  mockState.cargoLatestImpl = async () => ({ latest: '0.2.0', reachable: true })
  mockState.crateShaImpl = async () => ({ sha: SHA_B })
  const cargoRes = await probeMemberRelease({ name: 'repo' })
  assert.equal(cargoRes.verdict, 'released')
  assert.equal(cargoRes.artifact, 'core-crate')

  resetMocks()
  mockState.spawnImpl = async (_cmd, args) => {
    const apiPath = args[1]!
    if (apiPath === 'repos/example-org/repo/contents/package.json') {
      throw new Error('boom root')
    }
    if (apiPath === 'repos/example-org/repo/contents/packages') {
      return {
        stdout: Array.from({ length: 26 }, (_, i) => `pkg-${i}`).join('\n'),
      }
    }
    if (apiPath === 'repos/example-org/repo/contents/.config/repo/vowen.json') {
      return { stdout: encode('{bad json') }
    }
    if (apiPath === 'repos/example-org/repo/contents/crates') {
      return { stdout: 'a\nb\n' }
    }
    if (apiPath === 'repos/example-org/repo/contents/crates/a/Cargo.toml') {
      throw new Error('crate read failed')
    }
    throw new Error('HTTP 404')
  }
  const errRes = await probeMemberRelease({ name: 'repo' })
  assert.equal(errRes.verdict, 'unverified')
  assert.match(errRes.reason ?? '', /boom root/)

  resetMocks()
  mockState.spawnImpl = async (_cmd, args) => {
    const apiPath = args[1]!
    if (apiPath === 'repos/example-org/repo/contents/.config/repo/vowen.json') {
      return { stdout: encode('{bad') }
    }
    throw new Error('HTTP 404')
  }
  assert.deepEqual(await probeMemberRelease({ name: 'repo' }), {
    reason: 'the release package list in vowen.json is invalid',
    verdict: 'unverified',
  })

  resetMocks()
  mockState.spawnImpl = async (_cmd, args) => {
    const apiPath = args[1]!
    if (apiPath === 'repos/example-org/repo/contents/packages') {
      throw new Error('dir list failed')
    }
    if (apiPath === 'repos/example-org/repo/contents/.config/repo/vowen.json') {
      throw new Error('config read failed')
    }
    throw new Error('HTTP 404')
  }
  const listErrRes = await probeMemberRelease({ name: 'repo' })
  assert.equal(listErrRes.verdict, 'unverified')
  assert.match(listErrRes.reason ?? '', /dir list failed/)

  resetMocks()
  mockState.spawnImpl = async (_cmd, args) => {
    const apiPath = args[1]!
    if (apiPath === 'repos/example-org/repo/contents/packages') {
      return {
        stdout: Array.from({ length: 26 }, (_, i) => `p${i}`).join('\n'),
      }
    }
    throw new Error('HTTP 404')
  }
  const capRes = await probeMemberRelease({ name: 'repo' })
  assert.equal(capRes.verdict, 'unverified')
  assert.match(capRes.reason ?? '', /25-manifest probe cap/)

  resetMocks()
  mockState.spawnImpl = async (_cmd, args) => {
    const apiPath = args[1]!
    if (apiPath === 'repos/example-org/repo/contents/packages') {
      return { stdout: 'subpkg\n' }
    }
    if (
      apiPath === 'repos/example-org/repo/contents/packages/subpkg/package.json'
    ) {
      throw new Error('subpkg read fail')
    }
    throw new Error('HTTP 404')
  }
  const subErrRes = await probeMemberRelease({ name: 'repo' })
  assert.equal(subErrRes.verdict, 'unverified')
  assert.match(subErrRes.reason ?? '', /subpkg read fail/)
})

test('probeMemberReleaseSources collects all anchors and surfaces unverified/unreleased', async () => {
  resetMocks()
  mockState.spawnImpl = async (_cmd, args) => {
    const apiPath = args[1]!
    if (apiPath === 'repos/example-org/repo/contents/packages') {
      return { stdout: 'one\ntwo\n' }
    }
    if (
      apiPath === 'repos/example-org/repo/contents/packages/one/package.json'
    ) {
      return { stdout: encode('{"name":"@scope/one"}') }
    }
    if (
      apiPath === 'repos/example-org/repo/contents/packages/two/package.json'
    ) {
      return { stdout: encode('{"name":"@scope/two"}') }
    }
    if (apiPath === 'repos/example-org/repo/contents/Cargo.toml') {
      return { stdout: encode('[package]\nname = "rust-one"\n') }
    }
    throw new Error('HTTP 404')
  }
  mockState.npmLatestImpl = async () => ({ latest: '1.0.0', reachable: true })
  mockState.npmGitHeadImpl = async name => ({
    reachable: true,
    sha: name === '@scope/one' ? SHA_UPPER : SHA_A,
    version: '1.0.0',
  })
  mockState.cargoLatestImpl = async () => ({ latest: '0.1.0', reachable: true })
  mockState.crateShaImpl = async () => ({ sha: SHA_B })
  assert.deepEqual(await probeMemberReleaseSources({ name: 'repo' }), {
    sourceShas: [SHA_UPPER.toLowerCase(), SHA_A, SHA_B],
    verdict: 'released',
  })

  mockState.crateShaImpl = async () => undefined
  assert.deepEqual(await probeMemberReleaseSources({ name: 'repo' }), {
    reason: 'rust-one has no valid source SHA',
    sourceShas: [],
    verdict: 'unverified',
  })

  mockState.npmLatestImpl = async () => ({ reachable: false })
  assert.deepEqual(await probeMemberReleaseSources({ name: 'repo' }), {
    reason: 'the npm registry could not be consulted for @scope/one',
    sourceShas: [],
    verdict: 'unverified',
  })

  mockState.npmLatestImpl = async () => ({ latest: '0.0.0', reachable: true })
  mockState.cargoLatestImpl = async () => ({
    latest: undefined,
    reachable: true,
  })
  assert.deepEqual(await probeMemberReleaseSources({ name: 'repo' }), {
    sourceShas: [],
    verdict: 'unreleased',
  })

  resetMocks()
  mockState.spawnImpl = async () => {
    throw new Error('HTTP 404')
  }
  assert.deepEqual(await probeMemberReleaseSources({ name: 'repo' }), {
    reason:
      'no publishable npm package or crate was named by its root, packages/*, or crates/* manifests',
    sourceShas: [],
    verdict: 'unverified',
  })
})
