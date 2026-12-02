import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'

import { hash } from '../../../.vowen/scripts/crypto/hash.mts'
import {
  main,
  parseArgs,
  placeFiles,
  rebuildHarnessAliases,
  untrackGeneratedOutputs,
  verifyFiles,
  walkFiles,
} from '../../../.vowen/scripts/fetch-vowen-pack.mts'
import type { BundleManifest } from '../../../.vowen/scripts/fetch-vowen-pack.mts'
import { VOWEN_CANONICAL_END_SENTINEL } from '../../../.vowen/scripts/fs/vowen-canonical-splice.mts'

const scriptPath = fileURLToPath(
  new URL('../../../.vowen/scripts/fetch-vowen-pack.mts', import.meta.url),
)

function createTarGz(entries: Record<string, string>): Buffer {
  const blocks: Buffer[] = []
  const dirsCreated = new Set<string>()

  const pushHeader = (name: string, size: number, isDir: boolean) => {
    const header = Buffer.alloc(512)
    header.write(name, 0, 100, 'utf8')
    header.write(isDir ? '0000755\0' : '0000644\0', 100, 8, 'ascii')
    header.write('0000000\0', 108, 8, 'ascii')
    header.write('0000000\0', 116, 8, 'ascii')
    header.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii')
    header.write('00000000000\0', 136, 12, 'ascii')
    header.write('        ', 148, 8, 'ascii')
    header.write(isDir ? '5' : '0', 156, 1, 'ascii')
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')
    let sum = 0
    for (let i = 0; i < 512; i += 1) {
      sum += header[i]!
    }
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
    blocks.push(header)
  }

  for (const [rel, content] of Object.entries(entries)) {
    const parts = rel.split('/')
    for (let i = 1; i < parts.length; i += 1) {
      const dir = `${parts.slice(0, i).join('/')}/`
      if (!dirsCreated.has(dir)) {
        dirsCreated.add(dir)
        pushHeader(dir, 0, true)
      }
    }
    const body = Buffer.from(content, 'utf8')
    pushHeader(rel, body.length, false)
    if (body.length > 0) {
      const payload = Buffer.alloc(Math.ceil(body.length / 512) * 512)
      body.copy(payload)
      blocks.push(payload)
    }
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}

function initGitRepo(dir: string, originUrl?: string): void {
  const init = spawnSync('git', ['init'], { cwd: dir, encoding: 'utf8' })
  assert.equal(init.status, 0, init.stderr)
  spawnSync('git', ['config', 'user.email', 'test@example.invalid'], {
    cwd: dir,
  })
  spawnSync('git', ['config', 'user.name', 'Test'], { cwd: dir })
  if (originUrl) {
    const remote = spawnSync('git', ['remote', 'add', 'origin', originUrl], {
      cwd: dir,
      encoding: 'utf8',
    })
    assert.equal(remote.status, 0, remote.stderr)
  }
}

function buildManifest(
  files: Record<string, string>,
  extra: Partial<Omit<BundleManifest, 'files'>> = {},
): BundleManifest {
  const hashes: Record<string, string> = {}
  for (const [rel, content] of Object.entries(files)) {
    hashes[rel] = hash('sha256', content, 'hex')
  }
  return {
    files: hashes,
    templateSha: 'abc1234',
    version: '1.0.0',
    ...extra,
  }
}

test('parseArgs parses defaults, overrides, and rejects invalid arguments', () => {
  const defaults = parseArgs(['--ref', 'deadbeef'])
  assert.equal(defaults.ref, 'deadbeef')
  assert.equal(defaults.repo, 'example-org/vowen')
  assert.equal(defaults.allowNonMember, false)
  assert.equal(defaults.reason, undefined)
  assert.equal(defaults.bundle, undefined)
  assert.ok(defaults.dest.length > 0)

  const custom = parseArgs([
    '--ref',
    'cafe1234',
    '--repo',
    'custom/repo',
    '--dest',
    '/tmp/dest',
    '--bundle',
    '/tmp/pack.tgz',
    '--allow-non-member',
    '--reason',
    'testing',
  ])
  assert.equal(custom.ref, 'cafe1234')
  assert.equal(custom.repo, 'custom/repo')
  assert.equal(custom.dest, '/tmp/dest')
  assert.equal(custom.bundle, '/tmp/pack.tgz')
  assert.equal(custom.allowNonMember, true)
  assert.equal(custom.reason, 'testing')

  assert.throws(() => parseArgs(['positional']))
  assert.throws(() => parseArgs(['--unknown-flag']))
})

test('walkFiles collects nested regular files relative to base and skips symlinks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-walk-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  mkdirSync(path.join(dir, 'a', 'b'), { recursive: true })
  writeFileSync(path.join(dir, 'root.txt'), 'root')
  writeFileSync(path.join(dir, 'a', 'b', 'nested.txt'), 'nested')
  symlinkSync(path.join(dir, 'root.txt'), path.join(dir, 'link.txt'))

  const found = walkFiles(dir, dir).toSorted()
  assert.deepEqual(found, ['a/b/nested.txt', 'root.txt'])
})

test('verifyFiles validates matching, missing, and mismatched sha256 entries', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-verify-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  writeFileSync(path.join(dir, 'ok.txt'), 'hello')
  writeFileSync(path.join(dir, 'bad.txt'), 'tampered')

  const manifest: BundleManifest = {
    files: {
      'ok.txt': hash('sha256', 'hello', 'hex'),
      'bad.txt': hash('sha256', 'original', 'hex'),
      'missing.txt': hash('sha256', 'missing', 'hex'),
    },
    templateSha: 'sha1',
    version: '1.0.0',
  }

  assert.deepEqual(verifyFiles(dir, manifest), [
    'sha256 mismatch: bad.txt',
    'missing from bundle: missing.txt',
  ])

  writeFileSync(path.join(dir, 'bad.txt'), 'original')
  writeFileSync(path.join(dir, 'missing.txt'), 'missing')
  assert.deepEqual(verifyFiles(dir, manifest), [])
})

test('placeFiles copies plain files, lifts mirror locks, and splices designated sentinel files', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-place-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const filesDir = path.join(dir, 'files')
  const destDir = path.join(dir, 'dest')
  mkdirSync(path.join(filesDir, '.config'), { recursive: true })
  mkdirSync(path.join(destDir, '.config'), { recursive: true })

  // Plain file overwriting a read-only (0o444) mirror-locked destination.
  writeFileSync(path.join(filesDir, 'plain.txt'), 'new-plain')
  const lockedDest = path.join(destDir, 'plain.txt')
  writeFileSync(lockedDest, 'old-plain')
  chmodSync(lockedDest, 0o444)

  // Designated splice file WITH end sentinel preserves member tail.
  const spliceRel = '.config/oxlintrc.json'
  const spliceSrc = `head-new\n${VOWEN_CANONICAL_END_SENTINEL}\nsource-tail`
  const spliceDest = `head-old\n${VOWEN_CANONICAL_END_SENTINEL}\nmember-tail`
  writeFileSync(path.join(filesDir, spliceRel), spliceSrc)
  writeFileSync(path.join(destDir, spliceRel), spliceDest)

  // Designated splice file WITHOUT end sentinel falls back to byte copy.
  const noSentinelRel = '.npmrc'
  writeFileSync(
    path.join(filesDir, noSentinelRel),
    'registry=https://example.invalid\n',
  )
  writeFileSync(path.join(destDir, noSentinelRel), 'old-npmrc')

  placeFiles(filesDir, ['plain.txt', spliceRel, noSentinelRel], destDir)

  assert.equal(readFileSync(lockedDest, 'utf8'), 'new-plain')
  // Restore write bit before rmSync cleanup if needed; rmSync handles 0o444 files in tmpdir.
  assert.equal(
    readFileSync(path.join(destDir, spliceRel), 'utf8'),
    `head-new\n${VOWEN_CANONICAL_END_SENTINEL}\nmember-tail`,
  )
  assert.equal(
    readFileSync(path.join(destDir, noSentinelRel), 'utf8'),
    'registry=https://example.invalid\n',
  )
})

test('untrackGeneratedOutputs handles empty lists, non-git dirs, real git repos, and git failures', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-untrack-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const emptyManifest = buildManifest({})
  assert.equal(await untrackGeneratedOutputs(dir, emptyManifest), 0)
  assert.equal(
    await untrackGeneratedOutputs(dir, {
      ...emptyManifest,
      generatedPaths: [],
    }),
    0,
  )

  const withGenerated = {
    ...emptyManifest,
    generatedPaths: ['opencode.json'],
  }
  // No .git in dir -> 0
  assert.equal(await untrackGeneratedOutputs(dir, withGenerated), 0)

  // Invalid .git file triggers git rm error -> caught, logs warning, returns 0
  const badGitDir = path.join(dir, 'bad-git')
  mkdirSync(badGitDir)
  writeFileSync(path.join(badGitDir, '.git'), 'not-a-gitdir')
  assert.equal(await untrackGeneratedOutputs(badGitDir, withGenerated), 0)

  // Real git repo with tracked generated file -> untracked, file stays on disk
  const repoDir = path.join(dir, 'repo')
  mkdirSync(repoDir)
  initGitRepo(repoDir)
  writeFileSync(path.join(repoDir, 'opencode.json'), '{}')
  spawnSync('git', ['add', 'opencode.json'], { cwd: repoDir })
  spawnSync('git', ['commit', '-m', 'init'], { cwd: repoDir })

  assert.equal(await untrackGeneratedOutputs(repoDir, withGenerated), 1)
  assert.equal(existsSync(path.join(repoDir, 'opencode.json')), true)
  const lsFiles = spawnSync('git', ['ls-files', 'opencode.json'], {
    cwd: repoDir,
    encoding: 'utf8',
  })
  assert.equal(lsFiles.stdout.trim(), '')
})

test('rebuildHarnessAliases succeeds when prepare.mts exits 0 and logs when missing', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-aliases-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  // Missing prepare.mts -> catches non-zero exit and logs fallback note
  await rebuildHarnessAliases(dir)

  // Present prepare.mts exiting 0 -> succeeds cleanly
  mkdirSync(path.join(dir, '.vowen', 'scripts'), { recursive: true })
  writeFileSync(
    path.join(dir, '.vowen', 'scripts', 'prepare.mts'),
    'process.exit(0)\n',
  )
  await rebuildHarnessAliases(dir)
})

test('main handles missing ref, membership gate refusal, missing bundle files, invalid layout, verify fail, and missing seed', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-main-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const savedArgv = process.argv
  t.after(() => {
    process.argv = savedArgv
  })

  // 1. Missing --ref
  process.argv = ['node', 'fetch-vowen-pack.mts']
  assert.equal(await main(), 1)

  // 2. Non-member refusal
  const nonMemberDest = path.join(dir, 'non-member')
  mkdirSync(nonMemberDest)
  process.argv = [
    'node',
    'fetch-vowen-pack.mts',
    '--ref',
    'sha1',
    '--dest',
    nonMemberDest,
  ]
  assert.equal(await main(), 1)

  // 3. Missing manifest in --bundle mode (with --allow-non-member)
  const bundleDir = path.join(dir, 'bundle')
  mkdirSync(bundleDir)
  const missingTar = path.join(bundleDir, 'pack.tar.gz')
  process.argv = [
    'node',
    'fetch-vowen-pack.mts',
    '--ref',
    'sha1',
    '--dest',
    nonMemberDest,
    '--allow-non-member',
    '--reason',
    'unit-test',
    '--bundle',
    missingTar,
  ]
  assert.equal(await main(), 1)

  // 4. Manifest present, tarball missing
  const manifestPath = path.join(bundleDir, 'publish-bundle-manifest.json')
  writeFileSync(
    manifestPath,
    JSON.stringify(buildManifest({ 'a.txt': 'hello' })),
  )
  assert.equal(await main(), 1)

  // 5. Tarball present, but missing files/ directory
  writeFileSync(missingTar, createTarGz({ 'other/a.txt': 'hello' }))
  assert.equal(await main(), 1)

  // 6. Tarball has files/, but verification fails (sha256 mismatch)
  writeFileSync(missingTar, createTarGz({ 'files/a.txt': 'wrong' }))
  assert.equal(await main(), 1)

  // 7. Non-bundle mode fails closed when dep-0 seed is absent in repoRoot
  process.argv = [
    'node',
    'fetch-vowen-pack.mts',
    '--ref',
    'sha1',
    '--dest',
    nonMemberDest,
    '--allow-non-member',
    '--reason',
    'unit-test',
  ]
  assert.equal(await main(), 1)
})

test('CLI entrypoint runs end-to-end with mocked fetcher and placement (bundle & remote modes)', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const bundleDir = path.join(dir, 'bundle')
  mkdirSync(bundleDir)
  const fileBody = 'export const ok = true\n'
  const manifest = buildManifest({ 'src/ok.txt': fileBody })
  const manifestPath = path.join(bundleDir, 'publish-bundle-manifest.json')
  const tarballPath = path.join(bundleDir, 'pack.tar.gz')
  writeFileSync(manifestPath, JSON.stringify(manifest))
  writeFileSync(tarballPath, createTarGz({ 'files/src/ok.txt': fileBody }))

  const destMember = path.join(dir, 'member-dest')
  mkdirSync(destMember)
  initGitRepo(destMember, 'https://github.com/example-org/vowen-lib.git')

  const fetcherMock = path.join(dir, 'fetcher-mock.mjs')
  const preload = path.join(dir, 'preload.mjs')
  writeFileSync(
    fetcherMock,
    `export async function loadPackFetcher() {
  return async ({ ref, repo }) => {
    if (ref === 'bad-ref') {
      throw new Error('simulated fetch failure for ' + repo)
    }
    return {
      manifest: ${JSON.stringify(manifestPath)},
      tarball: ${JSON.stringify(tarballPath)},
    }
  }
}
export async function loadPackPlacement() {
  return {
    applyMovedPaths: () => Number(process.env.MOCK_MOVED || '0'),
    removeTombstonedPaths: () => Number(process.env.MOCK_TOMBSTONED || '0'),
  }
}\n`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.endsWith('/.vowen/scripts/fetch-vowen-pack.mts') &&
      specifier === './pack/fetcher.mts'
    ) {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(fetcherMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})\n`,
  )

  // 1. Remote fetch mode with moved > 0 and tombstoned > 0 into roster member
  const remoteRes = spawnSync(
    process.execPath,
    [
      '--import',
      preload,
      scriptPath,
      '--ref',
      'good-sha',
      '--repo',
      'example-org/vowen',
      '--dest',
      destMember,
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, MOCK_MOVED: '2', MOCK_TOMBSTONED: '1' },
    },
  )
  assert.equal(remoteRes.status, 0, remoteRes.stderr)
  assert.equal(
    readFileSync(path.join(destMember, 'src', 'ok.txt'), 'utf8'),
    fileBody,
  )
  assert.match(
    remoteRes.stdout,
    /moved 2 relocated path\(s\), removed 1 tombstoned path\(s\)/u,
  )

  // 2. Local bundle mode with moved === 0 and tombstoned === 0
  const bundleDest = path.join(dir, 'bundle-dest')
  mkdirSync(bundleDest)
  initGitRepo(bundleDest, 'https://github.com/example-org/vowen-lib.git')
  const bundleRes = spawnSync(
    process.execPath,
    [
      '--import',
      preload,
      scriptPath,
      '--ref',
      'bundle-sha',
      '--dest',
      bundleDest,
      '--bundle',
      tarballPath,
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, MOCK_MOVED: '0', MOCK_TOMBSTONED: '0' },
    },
  )
  assert.equal(bundleRes.status, 0, bundleRes.stderr)
  assert.equal(
    readFileSync(path.join(bundleDest, 'src', 'ok.txt'), 'utf8'),
    fileBody,
  )
  assert.match(bundleRes.stdout, /Placed 1 verified file\(s\) from bundle-sha/u)

  // 3. Help flag exits 0 via runMain
  const helpRes = spawnSync(process.execPath, [scriptPath, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
})
