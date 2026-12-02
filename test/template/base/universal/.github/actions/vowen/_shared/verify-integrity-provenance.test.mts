import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  checkStaleness,
  checksumsMatch,
  parseChecksumFile,
  verifyIntegrityProvenance,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/verify-integrity-provenance.mts'

const HEX_256 = 'a'.repeat(64)
const HEX_256_UPPER = 'A'.repeat(64)
const HEX_256_ALT = 'b'.repeat(64)
const HEX_384 = 'c'.repeat(96)
const HEX_512 = 'd'.repeat(128)

describe('verify-integrity-provenance', () => {
  describe('parseChecksumFile', () => {
    it('returns empty string for empty or whitespace input', () => {
      assert.equal(parseChecksumFile(''), '')
      assert.equal(parseChecksumFile('   \n\t  '), '')
      assert.equal(parseChecksumFile(undefined as unknown as string), '')
    })

    it('parses JSON arrays and objects by filename, name, path, or unnamed leaf', () => {
      const manifest = JSON.stringify([
        null,
        {
          version: 'go1.24.0',
          files: [
            { filename: 'go1.24.0.darwin-arm64.tar.gz', sha256: HEX_256_UPPER },
            { filename: 'go1.24.0.linux-amd64.tar.gz', sha256: HEX_256_ALT },
          ],
        },
      ])
      assert.equal(
        parseChecksumFile(manifest, {
          assetFilename: 'go1.24.0.linux-amd64.tar.gz',
        }),
        HEX_256_ALT,
      )
      assert.equal(parseChecksumFile(manifest), HEX_256)

      const sidecarByName = JSON.stringify({
        ignored: 'text',
        nested: { name: 'bin/tool.zip', sha512: HEX_512.toUpperCase() },
      })
      assert.equal(
        parseChecksumFile(sidecarByName, { assetFilename: 'tool.zip' }),
        HEX_512,
      )

      const sidecarByPath = JSON.stringify({
        artifacts: [
          { path: 'dist/other.tgz', sha256: HEX_256_ALT },
          { path: 'dist/target.tgz', sha256: HEX_256 },
        ],
      })
      assert.equal(
        parseChecksumFile(sidecarByPath, { assetFilename: 'target.tgz' }),
        HEX_256,
      )

      const unnamedLeaf = JSON.stringify({
        metadata: null,
        checksum: { sha256: HEX_256 },
      })
      assert.equal(
        parseChecksumFile(unnamedLeaf, { assetFilename: 'anything.tgz' }),
        HEX_256,
      )

      assert.equal(
        parseChecksumFile(
          JSON.stringify({ empty: { sha256: 'not-hex', sha512: 123 } }),
        ),
        '',
      )
      assert.equal(
        parseChecksumFile(
          JSON.stringify([{ filename: 'other', sha256: HEX_256 }]),
          {
            assetFilename: 'missing',
          },
        ),
        '',
      )
      assert.equal(
        parseChecksumFile(
          JSON.stringify({
            first: { filename: 'dir/', sha256: HEX_256_ALT },
            second: { filename: 'wanted.tgz', sha256: HEX_256 },
          }),
          { assetFilename: 'wanted.tgz' },
        ),
        HEX_256,
      )
    })

    it('falls through on invalid JSON and parses Debian Packages stanzas', () => {
      assert.equal(parseChecksumFile('{not valid json\n' + HEX_256), HEX_256)

      const packagesIndex = [
        'Package: other-pkg\nDescription: no checksum here',
        `Package: missing-filename\nSHA256: ${HEX_256_ALT}`,
        `Package: chrome-beta\nFilename: pool\\main\\g\\google-chrome.deb\nSHA256: ${HEX_256_UPPER}`,
      ].join('\n\n')

      assert.equal(
        parseChecksumFile(packagesIndex, {
          assetFilename: 'google-chrome.deb',
        }),
        HEX_256,
      )
      assert.equal(parseChecksumFile(packagesIndex), HEX_256_ALT)

      const unmatchedPackages = `Filename: pool/main/a.deb\nSHA256: ${HEX_256}`
      assert.equal(
        parseChecksumFile(unmatchedPackages, { assetFilename: 'b.deb' }),
        '',
      )
    })

    it('parses SHASUMS lines, binary markers, bare hex, and single-entry fallback', () => {
      const shasums = [
        '# comment line',
        '',
        `${HEX_256_ALT}  dist/alpha.tar.gz`,
        `${HEX_256} *dist/beta.tar.gz`,
      ].join('\n')

      assert.equal(
        parseChecksumFile(shasums, { assetFilename: 'beta.tar.gz' }),
        HEX_256,
      )
      assert.equal(parseChecksumFile(shasums), HEX_256_ALT)
      assert.equal(
        parseChecksumFile(shasums, { assetFilename: 'rustup-init.exe' }),
        HEX_256_ALT,
      )

      assert.equal(parseChecksumFile(`${HEX_256_UPPER}\n`), HEX_256)
      assert.equal(
        parseChecksumFile(`${HEX_256_UPPER}\n`, { assetFilename: 'tool.bin' }),
        HEX_256,
      )
      assert.equal(parseChecksumFile('not-a-hash-at-all'), '')
    })
  })

  describe('checksumsMatch', () => {
    it('compares sha256, sha384, and sha512 hex and base64 SRI digests', () => {
      assert.equal(checksumsMatch('invalid', HEX_256), false)
      assert.equal(checksumsMatch(`sha256-${HEX_256}`, ''), false)

      assert.equal(checksumsMatch(`sha256-${HEX_256}`, HEX_256_UPPER), true)
      assert.equal(checksumsMatch(`sha256-${HEX_256}`, HEX_256_ALT), false)
      assert.equal(checksumsMatch(`sha384-${HEX_384}`, HEX_384), true)
      assert.equal(checksumsMatch(`sha512-${HEX_512}`, HEX_512), true)

      const base64WithPad = Buffer.from(HEX_256, 'hex').toString('base64')
      const base64NoPad = base64WithPad.replace(/=+$/, '')
      assert.equal(checksumsMatch(`sha256-${base64WithPad}`, HEX_256), true)
      assert.equal(checksumsMatch(`sha256-${base64NoPad}`, HEX_256), true)
      assert.equal(checksumsMatch(`sha256-${base64NoPad}`, HEX_256_ALT), false)
    })
  })

  describe('checkStaleness', () => {
    it('handles unparseable dates, custom clocks, and maxAgeDays thresholds', () => {
      assert.equal(checkStaleness(''), undefined)
      assert.equal(checkStaleness('not-a-date'), undefined)
      assert.equal(checkStaleness('2026-99-99'), undefined)

      const fromDate = checkStaleness('2026-01-01T12:00:00Z', {
        now: new Date('2026-04-01T00:00:00Z'),
      })
      assert.deepEqual(fromDate ? { ...fromDate } : undefined, {
        ageDays: 90,
        stale: false,
      })

      const fromFn = checkStaleness('2026-01-01', {
        maxAgeDays: 30,
        now: () => new Date('2026-02-05T00:00:00Z'),
      })
      assert.deepEqual(fromFn ? { ...fromFn } : undefined, {
        ageDays: 35,
        stale: true,
      })

      const invalidMaxAge = checkStaleness('2026-01-01', {
        maxAgeDays: 0,
        now: new Date('2026-04-02T00:00:00Z'),
      })
      assert.deepEqual(invalidMaxAge ? { ...invalidMaxAge } : undefined, {
        ageDays: 91,
        stale: true,
      })

      const defaultNow = checkStaleness('2000-01-01')
      assert.equal(defaultNow?.stale, true)
    })
  })

  describe('verifyIntegrityProvenance', () => {
    it('passes immediately for non-object integrity or object without src/date', async () => {
      const strResult = await verifyIntegrityProvenance(`sha256-${HEX_256}`)
      assert.deepEqual(
        { ...strResult },
        {
          ok: true,
          reason: 'string integrity — no provenance check',
          status: 'pass',
        },
      )

      const nullResult = await verifyIntegrityProvenance(
        null as unknown as string,
      )
      assert.equal(nullResult.ok, true)
      assert.equal(nullResult.status, 'pass')

      const bareObject = await verifyIntegrityProvenance({
        value: `sha256-${HEX_256}`,
      })
      assert.deepEqual(
        { ...bareObject },
        {
          ok: true,
          reason: 'no src/date',
          status: 'pass',
        },
      )
    })

    it('reports fetch errors, HTTP errors, parse failures, and checksum mismatches', async t => {
      const fetchThrowsError = await verifyIntegrityProvenance(
        { src: 'https://example.test/sums', value: `sha256-${HEX_256}` },
        {
          fetch: async () => {
            throw new Error('socket hang up')
          },
        },
      )
      assert.equal(fetchThrowsError.ok, false)
      assert.equal(fetchThrowsError.status, 'fail')
      assert.match(fetchThrowsError.reason, /socket hang up/)

      const fetchThrowsString = await verifyIntegrityProvenance(
        { src: 'https://example.test/sums', value: `sha256-${HEX_256}` },
        {
          fetch: async () => {
            throw 'raw string failure'
          },
        },
      )
      assert.equal(fetchThrowsString.ok, false)
      assert.match(fetchThrowsString.reason, /raw string failure/)

      const fetchUndefined = await verifyIntegrityProvenance(
        { src: 'https://example.test/sums', value: `sha256-${HEX_256}` },
        {
          fetch: async () => undefined as unknown as Response,
        },
      )
      assert.equal(fetchUndefined.ok, false)
      assert.match(fetchUndefined.reason, /HTTP \?/)

      const fetch404 = await verifyIntegrityProvenance(
        { src: 'https://example.test/sums', value: `sha256-${HEX_256}` },
        {
          fetch: async () => new Response('missing', { status: 404 }),
        },
      )
      assert.equal(fetch404.ok, false)
      assert.match(fetch404.reason, /HTTP 404/)

      const unparseable = await verifyIntegrityProvenance(
        { src: 'https://example.test/sums', value: `sha256-${HEX_256}` },
        {
          fetch: async () => new Response('unparseable body', { status: 200 }),
        },
      )
      assert.equal(unparseable.ok, false)
      assert.match(unparseable.reason, /\(asset\)/)

      const unparseableNamed = await verifyIntegrityProvenance(
        { src: 'https://example.test/sums', value: `sha256-${HEX_256}` },
        {
          assetFilename: 'tool.tgz',
          fetch: async () => new Response('unparseable body', { status: 200 }),
        },
      )
      assert.equal(unparseableNamed.ok, false)
      assert.match(unparseableNamed.reason, /for tool\.tgz/)

      const mismatch = await verifyIntegrityProvenance(
        { src: 'https://example.test/sums', value: `sha256-${HEX_256}` },
        {
          assetFilename: 'tool.tgz',
          fetch: async () =>
            new Response(`${HEX_256_ALT}  tool.tgz\n`, { status: 200 }),
        },
      )
      assert.equal(mismatch.ok, false)
      assert.equal(mismatch.status, 'fail')
      assert.match(mismatch.reason, /provenance mismatch/)

      // Exercise default globalThis.fetch fallback without hitting the network.
      t.mock.method(
        globalThis,
        'fetch',
        async () => new Response(`${HEX_256}  tool.tgz\n`, { status: 200 }),
      )
      const verifiedViaGlobalFetch = await verifyIntegrityProvenance({
        src: 'https://example.test/sums',
        value: `sha256-${HEX_256}`,
      })
      assert.deepEqual(
        { ...verifiedViaGlobalFetch },
        {
          ok: true,
          reason: 'provenance verified',
          status: 'pass',
        },
      )
    })

    it('checks staleness with default warn, custom warn, strict mode, and unparseable date', async t => {
      const defaultErrors: string[] = []
      t.mock.method(console, 'error', (msg: string) => {
        defaultErrors.push(msg)
      })

      const fresh = await verifyIntegrityProvenance(
        {
          date: '2026-02-01',
          src: 'https://example.test/sums',
          value: `sha256-${HEX_256}`,
        },
        {
          fetch: async () => new Response(`${HEX_256}\n`, { status: 200 }),
          maxAgeDays: 60,
          now: new Date('2026-02-11T00:00:00Z'),
        },
      )
      assert.deepEqual(
        { ...fresh },
        {
          ageDays: 10,
          ok: true,
          reason: 'pin is 10 days old (within 60)',
          status: 'pass',
        },
      )

      const staleDefaultWarn = await verifyIntegrityProvenance(
        {
          date: '2025-01-01',
          value: `sha256-${HEX_256}`,
        },
        {
          now: new Date('2025-06-01T00:00:00Z'),
        },
      )
      assert.equal(staleDefaultWarn.ok, true)
      assert.equal(staleDefaultWarn.status, 'warn')
      assert.equal(staleDefaultWarn.stale, true)
      assert.match(staleDefaultWarn.reason, /the publisher/)
      assert.equal(defaultErrors.length, 1)

      const customWarns: string[] = []
      const staleStrict = await verifyIntegrityProvenance(
        {
          date: '2025-01-01',
          src: 'https://example.test/sums',
          value: `sha256-${HEX_256}`,
        },
        {
          fetch: async () => new Response(`${HEX_256}\n`, { status: 200 }),
          maxAgeDays: 30,
          now: new Date('2025-03-01T00:00:00Z'),
          strict: true,
          warn: msg => {
            customWarns.push(msg)
          },
        },
      )
      assert.equal(staleStrict.ok, false)
      assert.equal(staleStrict.status, 'fail')
      assert.equal(staleStrict.stale, true)
      assert.match(staleStrict.reason, /https:\/\/example\.test\/sums/)
      assert.deepEqual(customWarns, [])

      const badDateWithSrc = await verifyIntegrityProvenance(
        {
          date: 'invalid-date',
          src: 'https://example.test/sums',
          value: `sha256-${HEX_256}`,
        },
        {
          fetch: async () => new Response(`${HEX_256}\n`, { status: 200 }),
        },
      )
      assert.deepEqual(
        { ...badDateWithSrc },
        {
          ok: true,
          reason: 'provenance verified',
          status: 'pass',
        },
      )
    })
  })
})
