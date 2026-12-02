import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { fetchCanonicalManifest } from '../../../../.vowen/scripts/pack/canonical-proof.mts'
import { SEED_REL } from '../../../../.vowen/scripts/pack/fetcher.mts'

const VALID_SHA = '0123456789abcdef0123456789abcdef01234567'
const OTHER_SHA = 'fedcba9876543210fedcba9876543210fedcba98'
const CLI_PATH = path.resolve(
  process.cwd(),
  '.vowen/scripts/pack/canonical-proof.mts',
)
const CLI_URL = pathToFileURL(CLI_PATH).href
const FETCHER_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/pack/fetcher.mts'),
).href

test('fetchCanonicalManifest rejects invalid pack references', async () => {
  await assert.rejects(fetchCanonicalManifest(process.cwd(), ''), TypeError)
  await assert.rejects(
    fetchCanonicalManifest(process.cwd(), VALID_SHA.slice(0, 39)),
    /Invalid immutable vowen pack reference/,
  )
  await assert.rejects(
    fetchCanonicalManifest(process.cwd(), VALID_SHA.toUpperCase()),
    /Invalid immutable vowen pack reference/,
  )
})

test('fetchCanonicalManifest fails when green ref is missing or mismatched', async () => {
  await assert.rejects(
    fetchCanonicalManifest(process.cwd(), VALID_SHA, {
      resolveGreen: async () => undefined,
    }),
    /Canonical pack proof is unavailable/,
  )
  await assert.rejects(
    fetchCanonicalManifest(process.cwd(), VALID_SHA, {
      resolveGreen: async () => ({ ref: OTHER_SHA }),
    }),
    /Canonical pack proof is unavailable/,
  )
})

test('fetchCanonicalManifest reads fetched manifest and cleans up scratch directory', async () => {
  let seenScratch = ''
  let seenRepo = ''
  let seenRef = ''
  const manifest = await fetchCanonicalManifest(process.cwd(), VALID_SHA, {
    resolveGreen: async repo => {
      assert.equal(repo, 'example-org/vowen')
      return { ref: VALID_SHA }
    },
    fetchPack: async ({ ref, repo, tmp }) => {
      seenRef = ref
      seenRepo = repo
      seenScratch = tmp
      const manifestPath = path.join(tmp, 'manifest.json')
      writeFileSync(manifestPath, JSON.stringify({ files: { 'a.txt': '123' } }))
      return { manifest: manifestPath, tarball: path.join(tmp, 'pack.tgz') }
    },
  })

  assert.equal(seenRef, VALID_SHA)
  assert.equal(seenRepo, 'example-org/vowen')
  assert.notEqual(seenScratch, '')
  assert.equal(existsSync(seenScratch), false)
  assert.deepEqual(manifest, { files: { 'a.txt': '123' } })
})

test('fetchCanonicalManifest cleans up scratch directory even when fetchPack throws', async () => {
  let seenScratch = ''
  await assert.rejects(
    fetchCanonicalManifest(process.cwd(), VALID_SHA, {
      resolveGreen: async () => ({ ref: VALID_SHA }),
      fetchPack: async ({ tmp }) => {
        seenScratch = tmp
        throw new Error('fetch failed')
      },
    }),
    /fetch failed/,
  )
  assert.notEqual(seenScratch, '')
  assert.equal(existsSync(seenScratch), false)
})

test('fetchCanonicalManifest loads resolver and fetcher from the dep-0 seed by default', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'canonical-proof-seed-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))

  const seedPath = path.join(root, SEED_REL)
  mkdirSync(path.dirname(seedPath), { recursive: true })
  writeFileSync(
    seedPath,
    `import { writeFileSync } from 'node:fs'
import path from 'node:path'
export async function resolveGreenPack() {
  return { ref: ${JSON.stringify(VALID_SHA)} }
}
export async function fetchBundleSource({ tmp }) {
  const manifest = path.join(tmp, 'manifest.json')
  writeFileSync(manifest, JSON.stringify({ ok: true, source: 'seed' }))
  return { manifest, tarball: path.join(tmp, 'pack.tgz') }
}
`,
    'utf8',
  )

  const manifest = await fetchCanonicalManifest(root, VALID_SHA)
  assert.deepEqual(manifest, { ok: true, source: 'seed' })
})

test('canonical-proof.mts CLI handles --describe, --help, missing ref, and main execution', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'canonical-proof-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = spawnSync(
    process.execPath,
    [CLI_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const meta = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(meta.name, 'canonical-proof.mts')
  assert.match(meta.description, /canonical byte proof/)

  const helpRun = spawnSync(process.execPath, [CLI_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(
    helpRun.stdout,
    /Usage: node \.vowen\/scripts\/pack\/canonical-proof\.mts/,
  )

  const missingRefRun = spawnSync(process.execPath, [CLI_PATH], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(missingRefRun.status, 1)
  assert.match(missingRefRun.stderr, /Invalid immutable vowen pack reference/)

  const fetcherMockPath = path.join(dir, 'fetcher-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    fetcherMockPath,
    `import { writeFileSync } from 'node:fs'
import path from 'node:path'
export async function loadPackGreenResolver() {
  return async () => ({ ref: ${JSON.stringify(VALID_SHA)} })
}
export async function loadPackFetcher() {
  return async ({ tmp }) => {
    const manifest = path.join(tmp, 'manifest.json')
    writeFileSync(manifest, JSON.stringify({ cli: true, ref: ${JSON.stringify(VALID_SHA)} }))
    return { manifest, tarball: path.join(tmp, 'pack.tgz') }
  }
}
`,
    'utf8',
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const cliUrl = ${JSON.stringify(CLI_URL)}
const fetcherUrl = ${JSON.stringify(FETCHER_URL)}
const fetcherMockUrl = ${JSON.stringify(pathToFileURL(fetcherMockPath).href)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context)
    if (context.parentURL === cliUrl && resolved.url === fetcherUrl) {
      return { shortCircuit: true, url: fetcherMockUrl }
    }
    return resolved
  },
})
`,
    'utf8',
  )

  const mainRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, CLI_PATH, VALID_SHA],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(mainRun.status, 0, mainRun.stderr)
  assert.deepEqual(JSON.parse(mainRun.stdout), { cli: true, ref: VALID_SHA })
})
