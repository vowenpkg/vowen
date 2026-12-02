import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { gzipSync } from 'node:zlib'

import type { ReservationRequest } from '../../../../../.vowen/scripts/release/reservation/provenance.mts'
import type { ReservationReadIo } from '../../../../../.vowen/scripts/release/reservation/read.mts'
import {
  readReservationProvenance,
  verifyReservationProvenance,
} from '../../../../../.vowen/scripts/release/reservation/read.mts'

function createUstarHeader(
  entryPath: string,
  size: number,
  typeflag: '0' | '5',
  mode = typeflag === '5' ? '0000755' : '0000644',
): Buffer {
  const header = Buffer.alloc(512, 0)
  header.write(entryPath, 0, 100, 'utf8')
  header.write(mode + '\0', 100, 8, 'ascii')
  header.write('0000000\0', 108, 8, 'ascii')
  header.write('0000000\0', 116, 8, 'ascii')
  header.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii')
  header.write('00000000000\0', 136, 12, 'ascii')
  header.fill(0x20, 148, 156)
  header.write(typeflag, 156, 1, 'ascii')
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  let checksum = 0
  for (let i = 0; i < 512; i += 1) {
    checksum += header[i]!
  }
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
  return header
}

function buildTgz(
  entries: ReadonlyArray<{ path: string; content?: Buffer | string }>,
): Buffer {
  const chunks: Buffer[] = []
  for (const entry of entries) {
    const isDir = entry.path.endsWith('/')
    const body =
      entry.content === undefined
        ? Buffer.alloc(0)
        : typeof entry.content === 'string'
          ? Buffer.from(entry.content, 'utf8')
          : entry.content
    chunks.push(
      createUstarHeader(entry.path, isDir ? 0 : body.length, isDir ? '5' : '0'),
    )
    if (!isDir && body.length > 0) {
      chunks.push(body)
      const remainder = body.length % 512
      if (remainder !== 0) {
        chunks.push(Buffer.alloc(512 - remainder, 0))
      }
    }
  }
  chunks.push(Buffer.alloc(1024, 0))
  return gzipSync(Buffer.concat(chunks))
}

function makeBlobRecord(
  text: string,
  wrapBase64 = false,
): {
  content: string
  encoding: string
  sha: string
  size: number
} {
  const bytes = Buffer.from(text, 'utf8')
  const sha = crypto
    .createHash('sha1')
    .update('blob ' + bytes.length + '\0')
    .update(bytes)
    .digest('hex')
  const encoded = bytes.toString('base64')
  const content = wrapBase64 ? encoded.replace(/(.{16})/gu, '$1\n') : encoded
  return {
    content,
    encoding: 'base64',
    sha,
    size: bytes.length,
  }
}

interface Fixture {
  assetName: string
  assetUrl: string
  changelog: string
  childCommitSha: string
  childPkgBlob: ReturnType<typeof makeBlobRecord>
  childTreeSha: string
  changelogBlob: ReturnType<typeof makeBlobRecord>
  io: ReservationReadIo
  parentCommitSha: string
  parentPkgBlob: ReturnType<typeof makeBlobRecord>
  parentTreeSha: string
  prefix: string
  repository: string
  request: ReservationRequest
  routes: Map<string, unknown>
  sha512: string
  tarball: Buffer
}

function createFixture(options?: {
  name?: string
  repository?: string
  version?: string
  wrapBase64?: boolean
}): Fixture {
  const repository = options?.repository ?? 'example-org/example-pkg'
  const name = options?.name ?? 'example-pkg'
  const version = options?.version ?? '1.2.3'
  const tag = 'v' + version
  const parentCommitSha = '1'.repeat(40)
  const childCommitSha = '2'.repeat(40)
  const parentTreeSha = '3'.repeat(40)
  const childTreeSha = '4'.repeat(40)
  const readmeSha = '5'.repeat(40)

  const parentPkgText = JSON.stringify(
    { name, version: '1.2.2', description: 'pkg' },
    null,
    2,
  )
  const childPkgText = JSON.stringify(
    { name, version, description: 'pkg' },
    null,
    2,
  )
  const changelog = [
    '# Changelog',
    '',
    `## [${version}](https://github.com/${repository}/releases/tag/${tag}) - 2026-11-29`,
    '',
    '- Release notes.',
    '',
  ].join('\n')

  const parentPkgBlob = makeBlobRecord(parentPkgText, options?.wrapBase64)
  const childPkgBlob = makeBlobRecord(childPkgText, options?.wrapBase64)
  const changelogBlob = makeBlobRecord(changelog, options?.wrapBase64)

  const tarball = buildTgz([
    { path: 'package/package.json', content: childPkgText },
    { path: 'package/CHANGELOG.md', content: changelog },
  ])
  const sha512 = crypto.createHash('sha512').update(tarball).digest('hex')
  const assetName =
    name.replace(/^@/u, '').replace('/', '-') + '-' + version + '.tgz'
  const assetUrl = `https://github.com/${repository}/releases/download/${tag}/${assetName}`
  const prefix = `repos/${repository}`

  const request: ReservationRequest = {
    name,
    version,
    source: {
      gitCommit: parentCommitSha,
      uri: `git+https://github.com/${repository}@refs/heads/main`,
      reservation: {
        gitCommit: parentCommitSha,
        invocation: `https://github.com/${repository}/actions/runs/42/attempts/1`,
        ref: 'refs/heads/main',
        repository,
        sha512,
        subject: `pkg:npm/${name.replace(/^@/u, '%40')}@${version}`,
      },
    },
    tag: {
      commit: childCommitSha,
      tag,
    },
  }

  const routes = new Map<string, unknown>([
    [prefix, { full_name: repository, default_branch: 'main' }],
    [
      `${prefix}/commits/${childCommitSha}`,
      {
        sha: childCommitSha,
        parents: [{ sha: parentCommitSha }],
        commit: {
          tree: { sha: childTreeSha },
          verification: { verified: true },
        },
      },
    ],
    [
      `${prefix}/git/commits/${parentCommitSha}`,
      {
        sha: parentCommitSha,
        tree: { sha: parentTreeSha },
      },
    ],
    [
      `${prefix}/git/trees/${parentTreeSha}`,
      {
        sha: parentTreeSha,
        truncated: false,
        tree: [
          {
            mode: '100644',
            path: 'CHANGELOG.md',
            sha: '6'.repeat(40),
            type: 'blob',
          },
          {
            mode: '100644',
            path: 'README.md',
            sha: readmeSha,
            type: 'blob',
          },
          {
            mode: '100644',
            path: 'package.json',
            sha: parentPkgBlob.sha,
            type: 'blob',
          },
        ],
      },
    ],
    [
      `${prefix}/git/trees/${childTreeSha}`,
      {
        sha: childTreeSha,
        truncated: false,
        tree: [
          {
            mode: '100644',
            path: 'CHANGELOG.md',
            sha: changelogBlob.sha,
            type: 'blob',
          },
          {
            mode: '100644',
            path: 'README.md',
            sha: readmeSha,
            type: 'blob',
          },
          {
            mode: '100644',
            path: 'package.json',
            sha: childPkgBlob.sha,
            type: 'blob',
          },
        ],
      },
    ],
    [`${prefix}/git/blobs/${parentPkgBlob.sha}`, parentPkgBlob],
    [`${prefix}/git/blobs/${childPkgBlob.sha}`, childPkgBlob],
    [`${prefix}/git/blobs/${changelogBlob.sha}`, changelogBlob],
    [
      `${prefix}/releases/tags/${tag}`,
      {
        id: 101,
        immutable: true,
        draft: false,
        tag_name: tag,
        html_url: `https://github.com/${repository}/releases/tag/${tag}`,
        url: `https://api.github.com/${prefix}/releases/101`,
        assets: [
          {
            name: 'other-file.txt',
            state: 'uploaded',
            browser_download_url: `https://github.com/${repository}/releases/download/${tag}/other-file.txt`,
            size: 10,
          },
          {
            name: assetName,
            state: 'uploaded',
            browser_download_url: assetUrl,
            size: tarball.length,
          },
        ],
      },
    ],
    [
      `${prefix}/git/ref/tags/${tag}`,
      {
        ref: `refs/tags/${tag}`,
        object: {
          type: 'commit',
          sha: childCommitSha,
        },
      },
    ],
  ])

  const io: ReservationReadIo = {
    readJson: async endpoint => {
      if (!routes.has(endpoint)) {
        throw new Error(`Unexpected endpoint: ${endpoint}`)
      }
      return routes.get(endpoint)
    },
    readAsset: async url => {
      assert.equal(url, assetUrl)
      return tarball
    },
  }

  return {
    assetName,
    assetUrl,
    changelog,
    childCommitSha,
    childPkgBlob,
    childTreeSha,
    changelogBlob,
    io,
    parentCommitSha,
    parentPkgBlob,
    parentTreeSha,
    prefix,
    repository,
    request,
    routes,
    sha512,
    tarball,
  }
}

test('verifyReservationProvenance verifies unscoped package with lightweight tag', async () => {
  const fixture = createFixture()
  const result = await verifyReservationProvenance({
    repository: fixture.repository,
    request: fixture.request,
    io: fixture.io,
  })
  assert.deepEqual(result, {
    kind: 'verified',
    evidence: {
      attestedCommit: fixture.parentCommitSha,
      releaseCommit: fixture.childCommitSha,
      assetSha512: fixture.sha512,
      invocation: fixture.request.source.reservation!.invocation,
      tag: 'v1.2.3',
    },
  })
})

test('verifyReservationProvenance verifies scoped package, wrapped base64 blobs, annotated tags, and publishedTarball', async () => {
  const fixture = createFixture({
    name: '@example-org/scoped-pkg',
    repository: 'example-org/scoped-pkg',
    version: '2.0.0',
    wrapBase64: true,
  })
  const tagObj1 = 'a'.repeat(40)
  const tagObj2 = 'b'.repeat(40)
  fixture.routes.set(`${fixture.prefix}/git/ref/tags/v2.0.0`, {
    ref: 'refs/tags/v2.0.0',
    object: { type: 'tag', sha: tagObj1 },
  })
  fixture.routes.set(`${fixture.prefix}/git/tags/${tagObj1}`, {
    sha: tagObj1,
    object: { type: 'tag', sha: tagObj2 },
  })
  fixture.routes.set(`${fixture.prefix}/git/tags/${tagObj2}`, {
    sha: tagObj2,
    object: { type: 'commit', sha: fixture.childCommitSha },
  })

  const result = await verifyReservationProvenance({
    repository: fixture.repository,
    request: fixture.request,
    io: {
      ...fixture.io,
      readAsset: async () => {
        throw new Error(
          'should not fetch release asset when publishedTarball is given',
        )
      },
    },
    publishedTarball: fixture.tarball,
  })
  assert.equal(result.kind, 'verified')
})

test('verifyReservationProvenance rejects invalid request identity fields', async () => {
  const cases: Array<(fixture: Fixture) => { repository?: string }> = [
    f => {
      delete (f.request.source as { reservation?: unknown }).reservation
      return {}
    },
    () => ({ repository: 'not a valid repo' }),
    f => {
      f.request.source.reservation!.repository = 'other/repo'
      return {}
    },
    f => {
      f.request.source.gitCommit = '9'.repeat(40)
      return {}
    },
    f => {
      f.request.source.uri = 'git+https://github.com/other/repo@refs/heads/main'
      return {}
    },
    f => {
      f.request.source.reservation!.subject = 'pkg:npm/wrong@1.2.3'
      return {}
    },
    f => {
      f.request.name = 'InvalidName'
      return {}
    },
    f => {
      f.request.version = '1.2.3-beta.1'
      return {}
    },
    f => {
      f.request.tag.tag = 'v9.9.9'
      return {}
    },
    f => {
      f.request.tag.commit = 'not-a-sha'
      return {}
    },
  ]

  for (const mutate of cases) {
    const fixture = createFixture()
    const override = mutate(fixture)
    const result = await verifyReservationProvenance({
      repository: override.repository ?? fixture.repository,
      request: fixture.request,
      io: fixture.io,
    })
    assert.equal(result.kind, 'rejected')
  }
})

test('verifyReservationProvenance rejects invalid source repo, parent commit, blobs, and changelog heading', async () => {
  const mutators: Array<(fixture: Fixture) => void> = [
    f =>
      f.routes.set(f.prefix, {
        full_name: 'other/repo',
        default_branch: 'main',
      }),
    f =>
      f.routes.set(f.prefix, { full_name: f.repository, default_branch: 123 }),
    f =>
      f.routes.set(f.prefix, {
        full_name: f.repository,
        default_branch: 'develop',
      }),
    f =>
      f.routes.set(`${f.prefix}/git/commits/${f.parentCommitSha}`, {
        sha: '9'.repeat(40),
        tree: { sha: f.parentTreeSha },
      }),
    f =>
      f.routes.set(`${f.prefix}/git/commits/${f.parentCommitSha}`, {
        sha: f.parentCommitSha,
        tree: { sha: 'bad' },
      }),
    f =>
      f.routes.set(`${f.prefix}/git/blobs/${f.childPkgBlob.sha}`, {
        ...f.childPkgBlob,
        sha: '9'.repeat(40),
      }),
    f =>
      f.routes.set(`${f.prefix}/git/blobs/${f.childPkgBlob.sha}`, {
        ...f.childPkgBlob,
        encoding: 'utf-8',
      }),
    f =>
      f.routes.set(`${f.prefix}/git/blobs/${f.childPkgBlob.sha}`, {
        ...f.childPkgBlob,
        content: 123,
      }),
    f =>
      f.routes.set(`${f.prefix}/git/blobs/${f.childPkgBlob.sha}`, {
        ...f.childPkgBlob,
        size: -1,
      }),
    f =>
      f.routes.set(`${f.prefix}/git/blobs/${f.childPkgBlob.sha}`, {
        ...f.childPkgBlob,
        size: f.childPkgBlob.size + 1,
      }),
    f =>
      f.routes.set(`${f.prefix}/git/blobs/${f.childPkgBlob.sha}`, {
        ...f.childPkgBlob,
        content: f.childPkgBlob.content + '!',
      }),
    f => {
      const altered = Buffer.from(
        JSON.stringify({ name: 'example-pkg', version: '1.2.3', extra: true }),
      )
      f.routes.set(`${f.prefix}/git/blobs/${f.childPkgBlob.sha}`, {
        sha: f.childPkgBlob.sha,
        encoding: 'base64',
        content: altered.toString('base64'),
        size: altered.length,
      })
    },
    f => {
      const noHeading = '# Changelog\n\nNo release heading here.\n'
      const blob = makeBlobRecord(noHeading)
      f.routes.set(`${f.prefix}/git/blobs/${f.changelogBlob.sha}`, {
        ...blob,
        sha: f.changelogBlob.sha,
      })
      const badBlob = makeBlobRecord(noHeading)
      const tree = f.routes.get(`${f.prefix}/git/trees/${f.childTreeSha}`) as {
        sha: string
        truncated: boolean
        tree: Array<{ mode: string; path: string; sha: string; type: string }>
      }
      tree.tree[0]!.sha = badBlob.sha
      f.routes.set(`${f.prefix}/git/blobs/${badBlob.sha}`, badBlob)
    },
  ]

  for (const mutate of mutators) {
    const fixture = createFixture()
    mutate(fixture)
    const result = await verifyReservationProvenance({
      repository: fixture.repository,
      request: fixture.request,
      io: fixture.io,
    })
    assert.equal(result.kind, 'rejected')
  }
})

test('verifyReservationProvenance rejects invalid release metadata, assets, publishedTarball, and tags', async () => {
  const mutators: Array<
    (fixture: Fixture) => {
      io?: Partial<ReservationReadIo>
      publishedTarball?: Uint8Array
    }
  > = [
    f => {
      const rel = f.routes.get(`${f.prefix}/releases/tags/v1.2.3`) as Record<
        string,
        unknown
      >
      rel['immutable'] = false
      return {}
    },
    f => {
      const rel = f.routes.get(`${f.prefix}/releases/tags/v1.2.3`) as Record<
        string,
        unknown
      >
      rel['draft'] = true
      return {}
    },
    f => {
      const rel = f.routes.get(`${f.prefix}/releases/tags/v1.2.3`) as Record<
        string,
        unknown
      >
      rel['tag_name'] = 'v0.0.0'
      return {}
    },
    f => {
      const rel = f.routes.get(`${f.prefix}/releases/tags/v1.2.3`) as Record<
        string,
        unknown
      >
      rel['html_url'] = 'https://github.com/other/repo'
      return {}
    },
    f => {
      const rel = f.routes.get(`${f.prefix}/releases/tags/v1.2.3`) as Record<
        string,
        unknown
      >
      rel['id'] = 0
      return {}
    },
    f => {
      const rel = f.routes.get(`${f.prefix}/releases/tags/v1.2.3`) as Record<
        string,
        unknown
      >
      rel['url'] = 'https://api.github.com/wrong'
      return {}
    },
    f => {
      const rel = f.routes.get(`${f.prefix}/releases/tags/v1.2.3`) as Record<
        string,
        unknown
      >
      rel['assets'] = Array.from({ length: 100 }, () => ({ name: 'x' }))
      return {}
    },
    f => {
      const rel = f.routes.get(`${f.prefix}/releases/tags/v1.2.3`) as {
        assets: Array<Record<string, unknown>>
      }
      rel.assets = []
      return {}
    },
    f => {
      const rel = f.routes.get(`${f.prefix}/releases/tags/v1.2.3`) as {
        assets: Array<Record<string, unknown>>
      }
      rel.assets.push({ ...rel.assets[1]! })
      return {}
    },
    f => {
      const rel = f.routes.get(`${f.prefix}/releases/tags/v1.2.3`) as {
        assets: Array<Record<string, unknown>>
      }
      rel.assets[1]!['state'] = 'starter'
      return {}
    },
    f => {
      const rel = f.routes.get(`${f.prefix}/releases/tags/v1.2.3`) as {
        assets: Array<Record<string, unknown>>
      }
      rel.assets[1]!['browser_download_url'] = 'https://evil.example/file.tgz'
      return {}
    },
    f => {
      const rel = f.routes.get(`${f.prefix}/releases/tags/v1.2.3`) as {
        assets: Array<Record<string, unknown>>
      }
      rel.assets[1]!['size'] = 0
      return {}
    },
    () => ({
      io: {
        readAsset: async () => Uint8Array.from([1, 2, 3]),
      },
    }),
    f => ({
      io: {
        readAsset: async () => {
          const wrong = Buffer.alloc(f.tarball.length, 0xff)
          return wrong
        },
      },
    }),
    () => ({
      publishedTarball: new Uint8Array(0),
    }),
    () => ({
      publishedTarball: new Uint8Array(32 * 1024 * 1024 + 1),
    }),
    () => ({
      publishedTarball: Uint8Array.from([1, 2, 3, 4]),
    }),
    f => {
      f.routes.set(`${f.prefix}/git/ref/tags/v1.2.3`, {
        ref: 'refs/tags/v1.2.3',
        object: { type: 'tag', sha: 'bad-sha' },
      })
      return {}
    },
    f => {
      const tagSha = 'c'.repeat(40)
      f.routes.set(`${f.prefix}/git/ref/tags/v1.2.3`, {
        ref: 'refs/tags/v1.2.3',
        object: { type: 'tag', sha: tagSha },
      })
      f.routes.set(`${f.prefix}/git/tags/${tagSha}`, {
        sha: 'd'.repeat(40),
        object: { type: 'commit', sha: f.childCommitSha },
      })
      return {}
    },
    f => {
      const tagSha = 'e'.repeat(40)
      f.routes.set(`${f.prefix}/git/ref/tags/v1.2.3`, {
        ref: 'refs/tags/v1.2.3',
        object: { type: 'tag', sha: tagSha },
      })
      f.routes.set(`${f.prefix}/git/tags/${tagSha}`, {
        sha: tagSha,
        object: { type: 'tag', sha: tagSha },
      })
      return {}
    },
    f => {
      f.routes.set(`${f.prefix}/git/ref/tags/v1.2.3`, {
        ref: 'refs/tags/wrong',
        object: { type: 'commit', sha: f.childCommitSha },
      })
      return {}
    },
    f => {
      f.routes.set(`${f.prefix}/git/ref/tags/v1.2.3`, {
        ref: 'refs/tags/v1.2.3',
        object: { type: 'commit', sha: '9'.repeat(40) },
      })
      return {}
    },
  ]

  for (const mutate of mutators) {
    const fixture = createFixture()
    const overrides = mutate(fixture)
    const result = await verifyReservationProvenance({
      repository: fixture.repository,
      request: fixture.request,
      io: {
        ...fixture.io,
        ...overrides.io,
      },
      publishedTarball: overrides.publishedTarball,
    })
    assert.equal(result.kind, 'rejected')
  }
})

function createTempGitRepo(t: test.TestContext, originUrl?: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-read-repo-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  if (originUrl !== undefined) {
    const init = spawnSync('git', ['init'], { cwd: dir, encoding: 'utf8' })
    assert.equal(init.status, 0)
    const remote = spawnSync('git', ['remote', 'add', 'origin', originUrl], {
      cwd: dir,
      encoding: 'utf8',
    })
    assert.equal(remote.status, 0)
  }
  return dir
}

function makeChunkedResponse(
  chunks: readonly Uint8Array[],
  status = 200,
): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk)
      }
      controller.close()
    },
  })
  return new Response(stream, { status })
}

test('readReservationProvenance rejects repositories without a GitHub origin', async t => {
  const fixture = createFixture()
  const noGitDir = createTempGitRepo(t)
  const noGitResult = await readReservationProvenance(noGitDir, fixture.request)
  assert.deepEqual(noGitResult, {
    kind: 'rejected',
    detail: 'the audit repository could not be identified',
  })

  const nonGithubDir = createTempGitRepo(t, 'https://gitlab.com/org/repo.git')
  const nonGithubResult = await readReservationProvenance(
    nonGithubDir,
    fixture.request,
  )
  assert.deepEqual(nonGithubResult, {
    kind: 'rejected',
    detail: 'the audit repository could not be identified',
  })
})

test('readReservationProvenance fetches via GitHub API with and without GH_TOKEN and handles stream responses', async t => {
  const fixture = createFixture()
  const repoDir = createTempGitRepo(
    t,
    `https://github.com/${fixture.repository}.git`,
  )
  const previousToken = process.env['GH_TOKEN']
  t.after(() => {
    if (previousToken === undefined) {
      delete process.env['GH_TOKEN']
    } else {
      process.env['GH_TOKEN'] = previousToken
    }
  })

  const seenAuthHeaders: Array<string | null> = []
  t.mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url === fixture.assetUrl) {
        const midpoint = Math.floor(fixture.tarball.length / 2)
        return makeChunkedResponse([
          fixture.tarball.subarray(0, midpoint),
          fixture.tarball.subarray(midpoint),
        ])
      }
      const apiPrefix = 'https://api.github.com/'
      assert.ok(url.startsWith(apiPrefix))
      const headers = new Headers(init?.headers)
      seenAuthHeaders.push(headers.get('authorization'))
      const endpoint = url.slice(apiPrefix.length)
      const payload = fixture.routes.get(endpoint)
      assert.notEqual(payload, undefined, `Missing route for ${endpoint}`)
      const jsonBytes = Buffer.from(JSON.stringify(payload), 'utf8')
      return makeChunkedResponse([jsonBytes])
    },
  )

  process.env['GH_TOKEN'] = 'ghp_12345678901234567890'
  const verifiedWithToken = await readReservationProvenance(
    repoDir,
    fixture.request,
  )
  assert.equal(verifiedWithToken.kind, 'verified')
  assert.ok(
    seenAuthHeaders.every(
      header => header === 'Bearer ghp_12345678901234567890',
    ),
  )

  seenAuthHeaders.length = 0
  delete process.env['GH_TOKEN']
  const verifiedWithoutToken = await readReservationProvenance(
    repoDir,
    fixture.request,
  )
  assert.equal(verifiedWithoutToken.kind, 'verified')
  assert.ok(seenAuthHeaders.every(header => header === null))
})

test('readReservationProvenance handles fetch errors, redirects, empty bodies, and oversized responses', async t => {
  const fixture = createFixture()
  const repoDir = createTempGitRepo(
    t,
    `https://github.com/${fixture.repository}.git`,
  )
  const previousToken = process.env['GH_TOKEN']
  delete process.env['GH_TOKEN']
  t.after(() => {
    if (previousToken === undefined) {
      delete process.env['GH_TOKEN']
    } else {
      process.env['GH_TOKEN'] = previousToken
    }
  })

  // 1. API HTTP error
  const apiErrorMock = t.mock.method(globalThis, 'fetch', async () => {
    return new Response(null, { status: 404 })
  })
  assert.equal(
    (await readReservationProvenance(repoDir, fixture.request)).kind,
    'rejected',
  )
  apiErrorMock.mock.restore()

  // 2. API redirect response
  const redirectMock = t.mock.method(globalThis, 'fetch', async () => {
    return {
      ok: true,
      redirected: true,
      status: 200,
      body: null,
    } as unknown as Response
  })
  assert.equal(
    (await readReservationProvenance(repoDir, fixture.request)).kind,
    'rejected',
  )
  redirectMock.mock.restore()

  // 3. Null response body on API call
  const nullBodyMock = t.mock.method(globalThis, 'fetch', async () => {
    return new Response(null, { status: 200 })
  })
  assert.equal(
    (await readReservationProvenance(repoDir, fixture.request)).kind,
    'rejected',
  )
  nullBodyMock.mock.restore()

  // 4. Oversized JSON response (> 4 MiB) cancels reader and rejects
  let cancelled = false
  const oversizedJsonMock = t.mock.method(globalThis, 'fetch', async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(2 * 1024 * 1024))
      },
      cancel() {
        cancelled = true
      },
    })
    return new Response(stream, { status: 200 })
  })
  assert.equal(
    (await readReservationProvenance(repoDir, fixture.request)).kind,
    'rejected',
  )
  assert.equal(cancelled, true)
  oversizedJsonMock.mock.restore()

  // 5. Asset download HTTP error
  const assetErrorMock = t.mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request) => {
      const url = String(input)
      if (url === fixture.assetUrl) {
        return new Response(null, { status: 500 })
      }
      const endpoint = url.slice('https://api.github.com/'.length)
      return new Response(JSON.stringify(fixture.routes.get(endpoint)), {
        status: 200,
      })
    },
  )
  assert.equal(
    (await readReservationProvenance(repoDir, fixture.request)).kind,
    'rejected',
  )
  assetErrorMock.mock.restore()
})
