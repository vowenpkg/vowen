import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  formatGeneratedDoc,
  isDocsArtifactEnabled,
  normalizeGeneratedDoc,
  resolveDocsRenderContext,
  runDocsArtifact,
} from '../../../../../.vowen/scripts/lib/api-docs/docs-artifact.mts'
import type { DocsArtifactSpec } from '../../../../../.vowen/scripts/lib/api-docs/docs-artifact.mts'

function makeTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-docs-artifact-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function writeVowenConfig(repoRoot: string, raw: string): void {
  const dir = path.join(repoRoot, '.config', 'repo')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'vowen.json'), raw, 'utf8')
}

function writeSamplePackage(
  repoRoot: string,
  manifest: Record<string, unknown>,
): void {
  writeFileSync(
    path.join(repoRoot, 'package.json'),
    JSON.stringify(manifest, null, 2),
    'utf8',
  )
  const srcDir = path.join(repoRoot, 'src', 'ai')
  mkdirSync(srcDir, { recursive: true })
  writeFileSync(
    path.join(srcDir, 'http.ts'),
    `/**\n * @file HTTP client helpers. Extra sentence.\n */\nexport const ok = true\n`,
    'utf8',
  )
}

const apiMdSpec: DocsArtifactSpec = {
  command: 'pnpm run gen:api-md',
  key: 'apiMd',
  relPath: 'docs/API.md',
  render: ctx =>
    `# ${ctx.packageName}\n\n${ctx.packageDescription}\n\nExports: ${ctx.rows.map(r => r.subpath).join(', ')}\n`,
}

test('isDocsArtifactEnabled checks docs.<key> === true in .config/repo/vowen.json', t => {
  const missingRepo = makeTempRepo(t)
  assert.equal(isDocsArtifactEnabled('apiMd', missingRepo), false)

  const noDocsRepo = makeTempRepo(t)
  writeVowenConfig(noDocsRepo, JSON.stringify({ name: 'x' }))
  assert.equal(isDocsArtifactEnabled('apiMd', noDocsRepo), false)

  const arrayDocsRepo = makeTempRepo(t)
  writeVowenConfig(arrayDocsRepo, JSON.stringify({ docs: ['apiMd'] }))
  assert.equal(isDocsArtifactEnabled('apiMd', arrayDocsRepo), false)

  const disabledRepo = makeTempRepo(t)
  writeVowenConfig(
    disabledRepo,
    JSON.stringify({ docs: { apiMd: 'yes', llmsTxt: false } }),
  )
  assert.equal(isDocsArtifactEnabled('apiMd', disabledRepo), false)
  assert.equal(isDocsArtifactEnabled('llmsTxt', disabledRepo), false)

  const enabledRepo = makeTempRepo(t)
  writeVowenConfig(
    enabledRepo,
    JSON.stringify({ docs: { apiMd: true, llmsTxt: true } }),
  )
  assert.equal(isDocsArtifactEnabled('apiMd', enabledRepo), true)
  assert.equal(isDocsArtifactEnabled('llmsTxt', enabledRepo), true)
  assert.equal(typeof isDocsArtifactEnabled('apiMd'), 'boolean')
})

test('normalizeGeneratedDoc normalizes CRLF, intra-line spacing, and trailing blanks', () => {
  const input = '  #   Title \t\r\n| col1   |   col2 |\r\n\r\n\n'
  assert.equal(normalizeGeneratedDoc(input), '# Title\n| col1 | col2 |')
})

test('resolveDocsRenderContext returns undefined for missing, invalid, non-object, or export-less manifests', t => {
  const noPkg = makeTempRepo(t)
  assert.equal(resolveDocsRenderContext(noPkg), undefined)

  const badJson = makeTempRepo(t)
  writeFileSync(path.join(badJson, 'package.json'), '{not-json', 'utf8')
  assert.equal(resolveDocsRenderContext(badJson), undefined)

  const arrayJson = makeTempRepo(t)
  writeFileSync(path.join(arrayJson, 'package.json'), '[]', 'utf8')
  assert.equal(resolveDocsRenderContext(arrayJson), undefined)

  const nullJson = makeTempRepo(t)
  writeFileSync(path.join(nullJson, 'package.json'), 'null', 'utf8')
  assert.equal(resolveDocsRenderContext(nullJson), undefined)

  const emptyExports = makeTempRepo(t)
  writeFileSync(
    path.join(emptyExports, 'package.json'),
    JSON.stringify({ name: 'pkg', exports: { '.': './dist/index.js' } }),
    'utf8',
  )
  assert.equal(resolveDocsRenderContext(emptyExports), undefined)
})

test('resolveDocsRenderContext builds groups and falls back when name/description are absent', t => {
  const repoWithMeta = makeTempRepo(t)
  writeSamplePackage(repoWithMeta, {
    description: 'Sample package',
    exports: {
      './ai/http': { default: './dist/ai/http.js' },
    },
    name: '@acme/sample',
  })
  const ctx1 = resolveDocsRenderContext(repoWithMeta)
  assert.ok(ctx1)
  assert.equal(ctx1.packageName, '@acme/sample')
  assert.equal(ctx1.packageDescription, 'Sample package')
  assert.equal(ctx1.rows.length, 1)
  assert.deepEqual([...ctx1.groups.keys()], ['ai/'])

  const repoFallback = makeTempRepo(t)
  writeSamplePackage(repoFallback, {
    description: 123,
    exports: {
      './ai/http': { default: './dist/ai/http.js' },
    },
    name: null,
  })
  const ctx2 = resolveDocsRenderContext(repoFallback)
  assert.ok(ctx2)
  assert.equal(ctx2.packageName, path.basename(repoFallback))
  assert.equal(ctx2.packageDescription, '')
})

test('formatGeneratedDoc runs local formatter when present and ignores missing formatter failures', async t => {
  const repo = makeTempRepo(t)
  const target = path.join(repo, 'docs', 'API.md')
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, '# Doc\n', 'utf8')

  // Missing .vowen/scripts/format.mts fails spawn and is swallowed.
  await formatGeneratedDoc(target, repo)
  assert.equal(readFileSync(target, 'utf8'), '# Doc\n')

  // Present formatter script runs and succeeds.
  const formatterDir = path.join(repo, '.vowen', 'scripts')
  mkdirSync(formatterDir, { recursive: true })
  writeFileSync(
    path.join(formatterDir, 'format.mts'),
    `import { appendFileSync } from 'node:fs'\nappendFileSync(process.argv[2], 'formatted\\n', 'utf8')\n`,
    'utf8',
  )
  await formatGeneratedDoc(target, repo)
  assert.equal(readFileSync(target, 'utf8'), '# Doc\nformatted\n')
})

test('runDocsArtifact reports disabled and no-exports skips without writing files', async t => {
  const disabledRepo = makeTempRepo(t)
  const disabledOutcome = await runDocsArtifact(apiMdSpec, {
    repoRoot: disabledRepo,
  })
  assert.equal(disabledOutcome.kind, 'disabled')
  assert.match(disabledOutcome.message, /docs\.apiMd/)
  assert.equal(existsSync(path.join(disabledRepo, apiMdSpec.relPath)), false)

  const noExportsRepo = makeTempRepo(t)
  writeVowenConfig(noExportsRepo, JSON.stringify({ docs: { apiMd: true } }))
  const noExportsOutcome = await runDocsArtifact(apiMdSpec, {
    repoRoot: noExportsRepo,
  })
  assert.equal(noExportsOutcome.kind, 'no-exports')
  assert.match(noExportsOutcome.message, /no documentable subpath exports/)
  assert.equal(existsSync(path.join(noExportsRepo, apiMdSpec.relPath)), false)
})

test('runDocsArtifact checkOnly detects missing, stale, and whitespace-normalized current artifacts', async t => {
  const repo = makeTempRepo(t)
  writeVowenConfig(repo, JSON.stringify({ docs: { apiMd: true } }))
  writeSamplePackage(repo, {
    description: 'Desc',
    exports: { './ai/http': { default: './dist/ai/http.js' } },
    name: 'demo',
  })

  const missingOutcome = await runDocsArtifact(apiMdSpec, {
    checkOnly: true,
    repoRoot: repo,
  })
  assert.equal(missingOutcome.kind, 'stale')
  assert.match(missingOutcome.message, /is missing/)

  const absDoc = path.join(repo, apiMdSpec.relPath)
  mkdirSync(path.dirname(absDoc), { recursive: true })
  writeFileSync(absDoc, '# wrong\n', 'utf8')
  const staleOutcome = await runDocsArtifact(apiMdSpec, {
    checkOnly: true,
    repoRoot: repo,
  })
  assert.equal(staleOutcome.kind, 'stale')
  assert.match(staleOutcome.message, /is stale/)

  writeFileSync(
    absDoc,
    '#   demo\r\n\r\nDesc\r\n\r\nExports:   ai/http  \r\n\r\n',
    'utf8',
  )
  const currentOutcome = await runDocsArtifact(apiMdSpec, {
    checkOnly: true,
    repoRoot: repo,
  })
  assert.equal(currentOutcome.kind, 'current')
  assert.match(currentOutcome.message, /is current \(1 exports\)/)
})

test('runDocsArtifact writes through mirror locks and invokes onWrite or default formatter', async t => {
  const repo = makeTempRepo(t)
  writeVowenConfig(repo, JSON.stringify({ docs: { apiMd: true } }))
  writeSamplePackage(repo, {
    description: 'Desc',
    exports: { './ai/http': { default: './dist/ai/http.js' } },
    name: 'demo',
  })

  const writtenPaths: string[] = []
  const firstWrite = await runDocsArtifact(apiMdSpec, {
    onWrite: async absPath => {
      writtenPaths.push(absPath)
    },
    repoRoot: repo,
  })
  const absDoc = path.join(repo, apiMdSpec.relPath)
  assert.equal(firstWrite.kind, 'written')
  assert.match(firstWrite.message, /wrote docs\/API\.md \(1 exports\)/)
  assert.deepEqual(writtenPaths, [absDoc])
  assert.match(readFileSync(absDoc, 'utf8'), /# demo/)

  // Lock the file read-only (0o444) and overwrite via default onWrite path.
  chmodSync(absDoc, 0o444)
  const secondWrite = await runDocsArtifact(apiMdSpec, { repoRoot: repo })
  assert.equal(secondWrite.kind, 'written')
  assert.match(readFileSync(absDoc, 'utf8'), /Exports: ai\/http/)
  chmodSync(absDoc, 0o644)
})
