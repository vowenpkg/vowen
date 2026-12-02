import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

interface SpawnMockState {
  calls: Array<{ cmd: string; args: readonly string[]; options: unknown }>
  override:
    | {
        code: number | null
        stdout: string | Buffer
        stderr: string | Buffer
      }
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.multiPackageVerifySpawnMock')
const mockState: SpawnMockState = {
  calls: [],
  override: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:verify-child-process') {
      const realPath = new URL(
        '../../../../.vowen/scripts/process/child-process.mts',
        import.meta.url,
      ).href
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { spawn as realSpawn } from ${JSON.stringify(realPath)}
          const state = globalThis[Symbol.for('vowen.test.multiPackageVerifySpawnMock')]
          export function spawn(cmd, args, options) {
            state.calls.push({ cmd, args, options })
            if (state.override !== undefined) {
              const result = state.override
              return Promise.resolve(result)
            }
            return realSpawn(cmd, args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/util/multi-package-publish-verify.mts',
      ) &&
      specifier === '../process/child-process.mts'
    ) {
      return { shortCircuit: true, url: 'mock:verify-child-process' }
    }
    return nextResolve(specifier, context)
  },
})

const { MultiPackageStageError } =
  await import('../../../../.vowen/scripts/util/multi-package-publish.mts')
const {
  assertTripletList,
  extractVersionFromTag,
  findArchiveForTriplet,
  findRawBinaryForTriplet,
  parseShaSums,
  runCommand,
  runGh,
  sha256Of,
  verifyAttestation,
} =
  await import('../../../../.vowen/scripts/util/multi-package-publish-verify.mts')

describe('multi-package-publish-verify', () => {
  after(() => {
    delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
    hooks.deregister()
  })

  it('extracts semver and date-shortsha versions from release tags', () => {
    const semverPattern = /^acorn-rust-\d+\.\d+\.\d+(?:-[\w.]+)?$/
    assert.equal(
      extractVersionFromTag('acorn-rust-1.2.3', semverPattern),
      '1.2.3',
    )
    assert.equal(
      extractVersionFromTag(
        'acorn-rust-1.2.3-alpha.1',
        semverPattern,
        'semver',
      ),
      '1.2.3-alpha.1',
    )
    assert.equal(
      extractVersionFromTag('acorn-rust-latest', semverPattern),
      undefined,
    )
    assert.equal(extractVersionFromTag('other-1.2.3', semverPattern), undefined)

    const datePattern = /^binflate-\d{8}-[0-9a-f]+$/
    assert.equal(
      extractVersionFromTag(
        'binflate-20260507-f1e66a5',
        datePattern,
        'date-shortsha',
      ),
      '20260507.0.0-f1e66a5',
    )
    assert.equal(
      extractVersionFromTag('binflate-bad-tag', datePattern, 'date-shortsha'),
      undefined,
    )
    assert.equal(
      extractVersionFromTag(
        'other-20260507-f1e66a5',
        datePattern,
        'date-shortsha',
      ),
      undefined,
    )
  })

  it('parses SHA256SUMS ignoring blanks, comments, and malformed lines', () => {
    const hashA = 'a'.repeat(64)
    const hashB = 'B'.repeat(64)
    const text = [
      '',
      '# release checksums',
      `${hashA}  pkg-darwin-arm64.tgz`,
      `${hashB} *pkg-linux-x64.tar.gz\r`,
      'not-a-valid-line',
    ].join('\n')

    const sums = parseShaSums(text)
    assert.equal(sums.size, 2)
    assert.equal(sums.get('pkg-darwin-arm64.tgz'), hashA)
    assert.equal(sums.get('pkg-linux-x64.tar.gz'), 'b'.repeat(64))
  })

  it('finds archives, raw binaries, and computes sha256 digests in temp dirs', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mp-verify-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    writeFileSync(path.join(dir, 'tool-darwin-arm64.tgz'), 'tgz-bytes')
    writeFileSync(path.join(dir, 'tool-linux-x64.tar.gz'), 'targz-bytes')
    assert.equal(
      findArchiveForTriplet(dir, 'tool-', 'darwin-arm64'),
      'tool-darwin-arm64.tgz',
    )
    assert.equal(
      findArchiveForTriplet(dir, 'tool-', 'linux-x64'),
      'tool-linux-x64.tar.gz',
    )
    assert.equal(findArchiveForTriplet(dir, 'tool-', 'win32-x64'), undefined)

    const rawBin = path.join(dir, 'mycli-linux-x64-musl')
    const winBin = path.join(dir, 'mycli-win32-arm64.exe')
    writeFileSync(rawBin, 'elf-binary')
    writeFileSync(winBin, 'pe-binary')
    assert.equal(
      findRawBinaryForTriplet(dir, 'mycli', 'linux-x64-musl'),
      'mycli-linux-x64-musl',
    )
    assert.equal(
      findRawBinaryForTriplet(dir, 'mycli', 'win32-arm64'),
      'mycli-win32-arm64.exe',
    )
    assert.equal(findRawBinaryForTriplet(dir, 'mycli', 'darwin-x64'), undefined)

    const expectedHash = crypto
      .createHash('sha256')
      .update('elf-binary')
      .digest('hex')
    assert.equal(sha256Of(rawBin), expectedHash)
  })

  it('runs commands and gh wrapper without hitting network', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mp-verify-cmd-'))
    t.after(() => {
      mockState.override = undefined
      mockState.calls.length = 0
      rmSync(dir, { recursive: true, force: true })
    })

    const realRes = await runCommand(
      process.execPath,
      ['-e', "process.stdout.write('ok'); process.stderr.write('warn')"],
      dir,
    )
    assert.deepEqual(realRes, { code: 0, stdout: 'ok', stderr: 'warn' })

    mockState.override = {
      code: null,
      stdout: Buffer.from('buf-out'),
      stderr: Buffer.from('buf-err'),
    }
    const fallbackRes = await runGh(['release', 'view'], dir)
    assert.deepEqual(fallbackRes, { code: 1, stdout: '', stderr: '' })
    assert.equal(mockState.calls.at(-1)?.cmd, 'gh')
    assert.deepEqual(mockState.calls.at(-1)?.args, ['release', 'view'])
  })

  it('verifies attestations and throws MultiPackageStageError on failure', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mp-verify-attest-'))
    t.after(() => {
      mockState.override = undefined
      mockState.calls.length = 0
      rmSync(dir, { recursive: true, force: true })
    })

    const artifact = path.join(dir, 'acorn-linux-arm64-musl.tar.gz')
    const calls: Array<{ cmd: string; args: readonly string[]; cwd: string }> =
      []

    await verifyAttestation(
      artifact,
      'owner/repo',
      'owner/repo/.github/workflows/release.yml@refs/tags/v1.0.0',
      async (cmd, args, cwd) => {
        calls.push({ cmd, args, cwd })
        return { code: 0, stdout: 'Verified', stderr: '' }
      },
    )

    assert.deepEqual(calls, [
      {
        cmd: 'gh',
        args: [
          'attestation',
          'verify',
          artifact,
          '--repo',
          'owner/repo',
          '--signer-workflow',
          'owner/repo/.github/workflows/release.yml@refs/tags/v1.0.0',
        ],
        cwd: dir,
      },
    ])

    // Default command runner path using mocked spawn.
    mockState.override = { code: 0, stdout: 'ok', stderr: '' }
    await verifyAttestation(
      artifact,
      'owner/repo',
      'owner/repo/.github/workflows/release.yml@refs/tags/v1.0.0',
    )
    assert.equal(mockState.calls.at(-1)?.cmd, 'gh')

    await assert.rejects(
      () =>
        verifyAttestation(
          artifact,
          'owner/repo',
          'owner/repo/.github/workflows/release.yml@refs/tags/v1.0.0',
          async () => ({ code: 2, stdout: '', stderr: 'signature mismatch' }),
        ),
      err => {
        assert.ok(err instanceof MultiPackageStageError)
        assert.equal(err.stage, 'attestation')
        assert.equal(err.triplet, 'linux-arm64-musl')
        assert.match(
          err.message,
          /gh attestation verify failed for acorn-linux-arm64-musl\.tar\.gz \(exit 2\): signature mismatch/,
        )
        return true
      },
    )
  })

  it('validates canonical triplet lists and rejects unknown triplets', () => {
    assert.deepEqual(
      assertTripletList(['darwin-arm64', 'linux-x64-musl', 'win32-x64']),
      ['darwin-arm64', 'linux-x64-musl', 'win32-x64'],
    )

    assert.throws(
      () => assertTripletList(['darwin-arm64', 'freebsd-x64']),
      err => {
        assert.ok(err instanceof MultiPackageStageError)
        assert.equal(err.stage, 'triplet-conformance')
        assert.match(err.message, /freebsd-x64 is not a canonical/)
        return true
      },
    )
  })
})
