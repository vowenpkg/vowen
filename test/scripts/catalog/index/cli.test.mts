import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const script = fileURLToPath(
  new URL('../../../../scripts/catalog/index/cli.mts', import.meta.url),
)
const manifest = fileURLToPath(
  new URL('../../../../src/vowen/src/vowen/catalog/manifest.json', import.meta.url),
)

test('primordial catalog index writes only the requested manifest copy', t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'vowen-prim-index-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const output = path.join(directory, 'manifest.json')
  writeFileSync(output, readFileSync(manifest))
  const result = spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    env: { ...process.env, VOWEN_CATALOG_MANIFEST: output },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Indexed primordial CLI with \d+ local files/)
  const entries = JSON.parse(readFileSync(output, 'utf8')).entries
  assert.ok(entries.some(entry => entry.id === 'cli/prim'))
  assert.ok(entries.some(entry => entry.id === 'lint/primordials'))
  assert.ok(entries.some(entry => entry.id === 'transform/primordials'))
})

test('primordial catalog index validates archive, bundle outputs, and library targets', t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'vowen-prim-errors-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const output = path.join(directory, 'manifest.json')
  writeFileSync(output, readFileSync(manifest))

  const runWithMock = (name: string, fsBody: string, catalogBody?: string) => {
    const fsMock = path.join(directory, `${name}-fs.mjs`)
    const catalogMock = path.join(directory, `${name}-catalog.mjs`)
    const preload = path.join(directory, `${name}-preload.mjs`)
    writeFileSync(fsMock, fsBody)
    if (catalogBody) {
      writeFileSync(catalogMock, catalogBody)
    }
    writeFileSync(
      preload,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/scripts/catalog/index/cli.mts')) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(fsMock).href)} }
      }
      ${
        catalogBody
          ? `if (specifier.endsWith('/src/vowen/catalog.mts')) {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(catalogMock).href)} }
      }`
          : ''
      }
    }
    return nextResolve(specifier, ctx)
  },
})\n`,
    )
    return spawnSync(process.execPath, ['--import', preload, script], {
      encoding: 'utf8',
      env: { ...process.env, VOWEN_CATALOG_MANIFEST: output },
    })
  }

  const badArchive = runWithMock(
    'bad-archive',
    `import { readFileSync as realRead, readdirSync, writeFileSync } from 'node:fs'
export { readdirSync, writeFileSync }
export function readFileSync(file, encoding) {
  if (String(file).endsWith('archive.json')) {
    return JSON.stringify({ schemaVersion: 2, status: 'archived', files: [] })
  }
  return realRead(file, encoding)
}\n`,
  )
  assert.equal(badArchive.status, 1)
  assert.match(
    badArchive.stderr,
    /Unsupported primordial integration archive declaration/u,
  )

  const missingArchiveFile = runWithMock(
    'missing-archive',
    `import { readFileSync as realRead, readdirSync, writeFileSync } from 'node:fs'
export { readdirSync, writeFileSync }
export function readFileSync(file, encoding) {
  if (String(file).endsWith('archive.json')) {
    return JSON.stringify({ schemaVersion: 1, status: 'archived', files: ['missing.txt'] })
  }
  return realRead(file, encoding)
}\n`,
  )
  assert.equal(missingArchiveFile.status, 1)
  assert.match(
    missingArchiveFile.stderr,
    /Archived primordial reference is missing: packages\/prim\/missing\.txt/u,
  )

  const missingBundle = runWithMock(
    'missing-bundle',
    `import { readFileSync, readdirSync as realReaddir, writeFileSync } from 'node:fs'
export { readFileSync, writeFileSync }
export function readdirSync(dir, options) {
  const entries = realReaddir(dir, options)
  if (String(dir).endsWith('build/bin') || String(dir).endsWith('build\\\\bin')) {
    return entries.filter(entry => entry.name !== 'prim.mjs')
  }
  return entries
}\n`,
  )
  assert.equal(missingBundle.status, 1)
  assert.match(
    missingBundle.stderr,
    /Prim bundle output is missing: packages\/prim\/build\/bin\/prim\.mjs; run pnpm build:prim/u,
  )

  const badLibTarget = runWithMock(
    'bad-lib',
    `export { readFileSync, readdirSync, writeFileSync } from 'node:fs'\n`,
    `export function select() {
  return [{ files: { 'utilities/bad.mjs': '.vowen/scripts/other/bad.mjs' } }]
}\n`,
  )
  assert.equal(badLibTarget.status, 1)
  assert.match(
    badLibTarget.stderr,
    /CLI dependency lacks a local library target: utilities\/bad\.mjs/u,
  )
})
