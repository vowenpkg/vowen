import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  VOWEN_REGISTRY_REPO_NAME,
  VOWEN_REGISTRY_REPO_OWNER,
} from '../../../../../../../.vowen/scripts/registry/npm/settings/trusted-publisher/plan.mts'
import {
  parseVowenRegistryPackageBlobs,
  parseVowenRegistryPackageManifests,
  parseVowenRegistryRevision,
  readVowenRegistryWorklist,
} from '../../../../../../../.vowen/scripts/registry/npm/settings/trusted-publisher/worklist.mts'

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const SHA_C = 'C'.repeat(40)
const REPO = `${VOWEN_REGISTRY_REPO_OWNER}/${VOWEN_REGISTRY_REPO_NAME}`

test('parseVowenRegistryPackageManifests validates manifests, skips private, and sorts names', () => {
  assert.deepEqual(
    parseVowenRegistryPackageManifests([
      {
        source: 'pkg-z',
        text: JSON.stringify({
          name: '@vowen-registry/zeta',
          version: '1.0.0',
        }),
      },
      {
        source: 'pkg-priv',
        text: JSON.stringify({ name: 'internal-only', private: true }),
      },
      {
        source: 'pkg-a',
        text: JSON.stringify({
          name: '@vowen-registry/alpha',
          version: '2.0.0',
        }),
      },
    ]),
    ['@vowen-registry/alpha', '@vowen-registry/zeta'],
  )

  assert.throws(
    () =>
      parseVowenRegistryPackageManifests([{ source: 'bad-json', text: '{' }]),
    { name: 'TypeError', message: /Where: bad-json\..*Saw invalid JSON/ },
  )

  for (const text of ['null', '[]', '"str"', '123']) {
    assert.throws(
      () => parseVowenRegistryPackageManifests([{ source: 'non-obj', text }]),
      {
        name: 'TypeError',
        message: /Where: non-obj\..*Saw a non-object value/,
      },
    )
  }

  for (const manifest of [
    { name: 'wrong-scope', version: '1.0.0' },
    { name: 123, version: '1.0.0' },
    { name: '@vowen-registry/missing-ver' },
    { name: '@vowen-registry/empty-ver', version: '' },
  ]) {
    assert.throws(
      () =>
        parseVowenRegistryPackageManifests([
          { source: 'unpublishable', text: JSON.stringify(manifest) },
        ]),
      {
        name: 'TypeError',
        message: /not publishable.*Where: unpublishable\./,
      },
    )
  }

  assert.throws(
    () =>
      parseVowenRegistryPackageManifests([
        {
          source: 'first',
          text: JSON.stringify({
            name: '@vowen-registry/dup',
            version: '1.0.0',
          }),
        },
        {
          source: 'second',
          text: JSON.stringify({
            name: '@vowen-registry/dup',
            version: '1.0.0',
          }),
        },
      ]),
    {
      name: 'TypeError',
      message:
        /ownership is ambiguous.*Where: second\..*duplicate package @vowen-registry\/dup/,
    },
  )

  assert.throws(
    () =>
      parseVowenRegistryPackageManifests([
        { source: 'only-priv', text: JSON.stringify({ private: true }) },
      ]),
    { name: 'TypeError', message: /worklist is empty/ },
  )
  assert.throws(() => parseVowenRegistryPackageManifests([]), {
    name: 'TypeError',
    message: /worklist is empty/,
  })
})

test('parseVowenRegistryRevision parses 40-char SHA and rejects invalid responses', () => {
  assert.equal(
    parseVowenRegistryRevision(JSON.stringify({ sha: SHA_A })),
    SHA_A,
  )
  assert.equal(
    parseVowenRegistryRevision(JSON.stringify({ sha: SHA_C })),
    SHA_C,
  )

  assert.throws(() => parseVowenRegistryRevision('not-json'), {
    name: 'TypeError',
    message: /Saw invalid JSON/,
  })
  for (const body of ['null', '[]', '"abc"']) {
    assert.throws(() => parseVowenRegistryRevision(body), {
      name: 'TypeError',
      message: /Saw a non-object value/,
    })
  }
  for (const body of [
    JSON.stringify({}),
    JSON.stringify({ sha: 123 }),
    JSON.stringify({ sha: 'deadbeef' }),
    JSON.stringify({ sha: 'z'.repeat(40) }),
  ]) {
    assert.throws(() => parseVowenRegistryRevision(body), {
      name: 'TypeError',
      message: /revision is invalid/,
    })
  }
})

test('parseVowenRegistryPackageBlobs filters, validates, and sorts manifest blobs', () => {
  const treeBody = JSON.stringify({
    tree: [
      null,
      [],
      'str',
      { path: 123, sha: SHA_A, type: 'blob' },
      { path: 'README.md', sha: SHA_A, type: 'blob' },
      { path: 'packages/npm/z-pkg/package.json', sha: SHA_B, type: 'blob' },
      { path: 'packages/npm/a_pkg.1/package.json', sha: SHA_A, type: 'blob' },
      { path: 'packages/npm/a/b/package.json', sha: SHA_A, type: 'blob' },
    ],
    truncated: false,
  })
  assert.deepEqual(parseVowenRegistryPackageBlobs(treeBody), [
    { path: 'packages/npm/a_pkg.1/package.json', sha: SHA_A },
    { path: 'packages/npm/z-pkg/package.json', sha: SHA_B },
  ])

  assert.throws(
    () =>
      parseVowenRegistryPackageBlobs(
        JSON.stringify({ tree: [], truncated: true }),
      ),
    { name: 'TypeError', message: /tree is incomplete/ },
  )
  assert.throws(
    () =>
      parseVowenRegistryPackageBlobs(
        JSON.stringify({ tree: 'not-array', truncated: false }),
      ),
    { name: 'TypeError', message: /tree is incomplete/ },
  )

  for (const badEntry of [
    { path: 'packages/npm/bad/package.json', sha: SHA_A, type: 'tree' },
    { path: 'packages/npm/bad/package.json', sha: 42, type: 'blob' },
    { path: 'packages/npm/bad/package.json', sha: 'short', type: 'blob' },
  ]) {
    assert.throws(
      () =>
        parseVowenRegistryPackageBlobs(
          JSON.stringify({ tree: [badEntry], truncated: false }),
        ),
      { name: 'TypeError', message: /tree is ambiguous/ },
    )
  }

  assert.throws(
    () =>
      parseVowenRegistryPackageBlobs(
        JSON.stringify({
          tree: [
            { path: 'packages/npm/dup/package.json', sha: SHA_A, type: 'blob' },
            { path: 'packages/npm/dup/package.json', sha: SHA_B, type: 'blob' },
          ],
          truncated: false,
        }),
      ),
    { name: 'TypeError', message: /tree is ambiguous/ },
  )

  assert.throws(
    () =>
      parseVowenRegistryPackageBlobs(
        JSON.stringify({
          tree: [
            {
              path: 'packages/other/pkg/package.json',
              sha: SHA_A,
              type: 'blob',
            },
          ],
          truncated: false,
        }),
      ),
    { name: 'TypeError', message: /tree has no packages/ },
  )
})

test('readVowenRegistryWorklist reads commit, tree, and blobs with bounded concurrency', async () => {
  const blobs: Array<{ path: string; sha: string; type: 'blob' }> = []
  const blobResponses = new Map<string, string>()

  for (let i = 0; i < 10; i += 1) {
    const sha = i.toString(16).padStart(40, '0')
    const pkgDir = `pkg-${String(9 - i).padStart(2, '0')}`
    const manifestPath = `packages/npm/${pkgDir}/package.json`
    blobs.push({ path: manifestPath, sha, type: 'blob' })
    const rawManifest = JSON.stringify({
      name: `@vowen-registry/${pkgDir}`,
      version: '1.0.0',
    })
    const b64 = Buffer.from(rawManifest, 'utf8').toString('base64')
    const wrappedB64 = `${b64.slice(0, 12)}\n${b64.slice(12)}`
    blobResponses.set(
      `repos/${REPO}/git/blobs/${sha}`,
      JSON.stringify({ content: wrappedB64, encoding: 'base64' }),
    )
  }

  let activeBlobReads = 0
  let maxActiveBlobReads = 0

  const result = await readVowenRegistryWorklist({
    async capture(cmd, args) {
      assert.equal(cmd, 'gh')
      assert.equal(args[0], 'api')
      const endpoint = args[1]!
      if (endpoint === `repos/${REPO}/commits/HEAD`) {
        return { code: 0, stdout: JSON.stringify({ sha: SHA_A }) }
      }
      if (endpoint === `repos/${REPO}/git/trees/${SHA_A}?recursive=1`) {
        return {
          code: 0,
          stdout: JSON.stringify({ tree: blobs, truncated: false }),
        }
      }
      if (blobResponses.has(endpoint)) {
        activeBlobReads += 1
        maxActiveBlobReads = Math.max(maxActiveBlobReads, activeBlobReads)
        await new Promise(resolve => setTimeout(resolve, 5))
        activeBlobReads -= 1
        return { code: 0, stdout: blobResponses.get(endpoint)! }
      }
      throw new Error(`unexpected endpoint: ${endpoint}`)
    },
  })

  assert.equal(result.length, 10)
  assert.equal(result[0], '@vowen-registry/pkg-00')
  assert.equal(result[9], '@vowen-registry/pkg-09')
  assert.ok(maxActiveBlobReads <= 8)
  assert.ok(maxActiveBlobReads >= 2)
})

test('readVowenRegistryWorklist rejects unreadable API responses and invalid blobs', async () => {
  await assert.rejects(
    () =>
      readVowenRegistryWorklist({
        async capture() {
          return { code: 1, stdout: 'err' }
        },
      }),
    { name: 'Error', message: /evidence is unreadable/ },
  )

  await assert.rejects(
    () =>
      readVowenRegistryWorklist({
        async capture() {
          return { code: 0, stdout: '   \n  ' }
        },
      }),
    { name: 'Error', message: /evidence is unreadable/ },
  )

  for (const badBlob of [
    { content: 'e30=', encoding: 'utf8' },
    { content: 123, encoding: 'base64' },
    { content: '', encoding: 'base64' },
  ]) {
    await assert.rejects(
      () =>
        readVowenRegistryWorklist({
          async capture(_cmd, args) {
            const endpoint = args[1]!
            if (endpoint.endsWith('/commits/HEAD')) {
              return { code: 0, stdout: JSON.stringify({ sha: SHA_A }) }
            }
            if (endpoint.includes('/git/trees/')) {
              return {
                code: 0,
                stdout: JSON.stringify({
                  tree: [
                    {
                      path: 'packages/npm/one/package.json',
                      sha: SHA_B,
                      type: 'blob',
                    },
                  ],
                  truncated: false,
                }),
              }
            }
            return { code: 0, stdout: JSON.stringify(badBlob) }
          },
        }),
      { name: 'TypeError', message: /manifest blob is invalid/ },
    )
  }
})

test('readVowenRegistryWorklist uses default runCapture when capture option is omitted', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'vowen-worklist-test-'))
  const previousPath = process.env['PATH'] ?? ''
  t.after(() => {
    process.env['PATH'] = previousPath
    rmSync(dir, { force: true, recursive: true })
  })

  const ghPath = path.join(dir, 'gh')
  writeFileSync(
    ghPath,
    [
      '#!/bin/sh',
      'case "$2" in',
      `  repos/${REPO}/commits/HEAD) printf '{"sha":"${SHA_A}"}\\n' ;;`,
      `  repos/${REPO}/git/trees/${SHA_A}\\?recursive=1) printf '{"truncated":false,"tree":[{"path":"packages/npm/demo/package.json","sha":"${SHA_B}","type":"blob"}]}\\n' ;;`,
      `  repos/${REPO}/git/blobs/${SHA_B}) printf '{"encoding":"base64","content":"${Buffer.from('{"name":"@vowen-registry/demo","version":"1.0.0"}').toString('base64')}"}\\n' ;;`,
      '  *) exit 1 ;;',
      'esac',
    ].join('\n'),
    'utf8',
  )
  chmodSync(ghPath, 0o755)
  process.env['PATH'] = `${dir}${path.delimiter}${previousPath}`

  const names = await readVowenRegistryWorklist()
  assert.deepEqual(names, ['@vowen-registry/demo'])
})
