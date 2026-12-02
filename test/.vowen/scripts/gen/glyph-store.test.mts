import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  generateRepoGlyphs,
  glyphAssetPath,
  loadRepoGlyph,
  validateRepoGlyph,
} from '../../../../.vowen/scripts/gen/glyph-store.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-glyph-store-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function runGit(cwd: string, args: string[]): void {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  assert.equal(
    result.status,
    0,
    `git ${args.join(' ')} failed: ${result.stderr}`,
  )
}

function initGitRepo(cwd: string): void {
  runGit(cwd, ['init'])
  runGit(cwd, ['config', 'user.name', 'Test User'])
  runGit(cwd, ['config', 'user.email', 'test@example.com'])
  runGit(cwd, ['config', 'commit.gpgsign', 'false'])
}

function writeGlyphModule(checkout: string, body: string): void {
  const target = path.join(checkout, 'scripts', 'repo', 'gen', 'glyph.mts')
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, body)
}

const VALID_GLYPH_SOURCE = `export const REPO_GLYPH = {
  label: 'Test mark',
  parts: [
    {
      paths: ['M2 2h20v20H2z'],
    },
  ],
  source: 'Unit test glyph',
  viewBox: '0 0 24 24',
}
`

test('glyphAssetPath resolves inverse and transparent asset paths', () => {
  const root = path.join(os.tmpdir(), 'example-repo')
  assert.equal(
    glyphAssetPath(root, 'inverse'),
    path.join(root, 'assets', 'repo', 'logomark-inverse.svg'),
  )
  assert.equal(
    glyphAssetPath(root, 'transparent'),
    path.join(root, 'assets', 'repo', 'logomark.svg'),
  )
})

test('validateRepoGlyph validates structure, viewBox, source, label, and parts', () => {
  const base = {
    label: 'Valid mark',
    parts: [{ paths: ['M0 0h10v10H0z'] }],
    source: 'Derived from test',
    viewBox: '0   0  24\t24',
  }

  const normalized = validateRepoGlyph({
    ...base,
    parts: [
      {
        cutouts: ['M2 2h4v4H2z'],
        cutoutTransform: 'translate(1 1)',
        fillRule: 'nonzero',
        paths: ['M0 0h10v10H0z'],
        transform: 'scale(0.5)',
      },
      {
        fillRule: 'evenodd',
        paths: ['M1 1h2v2H1z'],
      },
    ],
  })
  assert.equal(normalized.viewBox, '0 0 24 24')
  assert.equal(normalized.parts.length, 2)
  assert.equal(normalized.parts[0]?.fillRule, 'nonzero')
  assert.equal(normalized.parts[0]?.cutoutTransform, 'translate(1 1)')
  assert.equal(normalized.parts[0]?.transform, 'scale(0.5)')

  assert.throws(() => validateRepoGlyph(null), /Invalid repository glyph/)
  assert.throws(() => validateRepoGlyph({}), /Invalid repository glyph/)
  assert.throws(
    () => validateRepoGlyph({ ...base, parts: [] }),
    /Invalid repository glyph/,
  )

  for (const badViewBox of [
    123,
    '   ',
    '0 0 24 <24',
    '0 0 24',
    '1 0 24 24',
    '0 1 24 24',
    '0 0 NaN NaN',
    '0 0 0 0',
    '0 0 -5 -5',
    '0 0 24 32',
  ]) {
    assert.throws(
      () => validateRepoGlyph({ ...base, viewBox: badViewBox }),
      /Invalid glyph (viewBox)/,
    )
  }

  assert.throws(
    () => validateRepoGlyph({ ...base, source: 42 }),
    /Invalid glyph source/,
  )
  assert.throws(
    () => validateRepoGlyph({ ...base, source: '   ' }),
    /Invalid glyph source/,
  )
  assert.throws(
    () => validateRepoGlyph({ ...base, label: 'bad"label' }),
    /Invalid glyph label/,
  )
  assert.throws(
    () => validateRepoGlyph({ ...base, label: '' }),
    /Invalid glyph label/,
  )

  assert.throws(
    () => validateRepoGlyph({ ...base, parts: [null] }),
    /Invalid glyph part/,
  )
  assert.throws(
    () =>
      validateRepoGlyph({
        ...base,
        parts: [{ fillRule: 'bogus', paths: ['M0 0h1v1z'] }],
      }),
    /Invalid glyph fill rule/,
  )
  assert.throws(
    () => validateRepoGlyph({ ...base, parts: [{ paths: [] }] }),
    /Invalid glyph paths/,
  )
  assert.throws(
    () => validateRepoGlyph({ ...base, parts: [{ paths: ['Z0 0'] }] }),
    /Invalid glyph paths/,
  )
  assert.throws(
    () => validateRepoGlyph({ ...base, parts: [{ paths: ['M0 0<'] }] }),
    /Invalid glyph paths/,
  )
  assert.throws(
    () =>
      validateRepoGlyph({
        ...base,
        parts: [{ cutouts: 'M0 0', paths: ['M0 0h1v1z'] }],
      }),
    /Invalid glyph cutouts/,
  )
  assert.throws(
    () =>
      validateRepoGlyph({
        ...base,
        parts: [{ cutoutTransform: 'a&b', paths: ['M0 0h1v1z'] }],
      }),
    /Invalid glyph cutoutTransform/,
  )
  assert.throws(
    () =>
      validateRepoGlyph({
        ...base,
        parts: [{ paths: ['M0 0h1v1z'], transform: 'scale(1)>' }],
      }),
    /Invalid glyph transform/,
  )
})

test('loadRepoGlyph handles missing, invalid paths, missing export, and valid module', async t => {
  const missingRoot = makeTempDir(t)
  assert.equal(await loadRepoGlyph(missingRoot), undefined)

  const symlinkDirRoot = makeTempDir(t)
  const realDir = path.join(symlinkDirRoot, 'real')
  mkdirSync(realDir)
  symlinkSync(realDir, path.join(symlinkDirRoot, 'scripts'))
  await assert.rejects(
    () => loadRepoGlyph(symlinkDirRoot),
    /Invalid glyph path/,
  )

  const dirTargetRoot = makeTempDir(t)
  mkdirSync(path.join(dirTargetRoot, 'scripts', 'repo', 'gen', 'glyph.mts'), {
    recursive: true,
  })
  await assert.rejects(() => loadRepoGlyph(dirTargetRoot), /Invalid glyph path/)

  const missingExportRoot = makeTempDir(t)
  writeGlyphModule(missingExportRoot, 'export const OTHER = 1\n')
  await assert.rejects(
    () => loadRepoGlyph(missingExportRoot),
    /Invalid glyph module/,
  )

  const nullExportRoot = makeTempDir(t)
  writeGlyphModule(nullExportRoot, 'export const REPO_GLYPH = null\n')
  await assert.rejects(
    () => loadRepoGlyph(nullExportRoot),
    /Invalid repository glyph/,
  )

  const validRoot = makeTempDir(t)
  writeGlyphModule(validRoot, VALID_GLYPH_SOURCE)
  const loaded = await loadRepoGlyph(validRoot)
  assert.equal(loaded?.label, 'Test mark')
  assert.equal(loaded?.viewBox, '0 0 24 24')
})

test('generateRepoGlyphs handles missing definitions, invalid output paths, checkMode, and git cleanliness', async t => {
  const emptyRoot = makeTempDir(t)
  assert.equal(await generateRepoGlyphs(emptyRoot), 0)

  const orphanAssetRoot = makeTempDir(t)
  const orphanPath = glyphAssetPath(orphanAssetRoot, 'transparent')
  mkdirSync(path.dirname(orphanPath), { recursive: true })
  writeFileSync(orphanPath, '<svg/>')
  await assert.rejects(
    () => generateRepoGlyphs(orphanAssetRoot),
    /Missing glyph definition/,
  )

  const badAssetDirRoot = makeTempDir(t)
  writeGlyphModule(badAssetDirRoot, VALID_GLYPH_SOURCE)
  mkdirSync(glyphAssetPath(badAssetDirRoot, 'inverse'), { recursive: true })
  await assert.rejects(
    () => generateRepoGlyphs(badAssetDirRoot, { checkMode: true }),
    /Invalid glyph path/,
  )

  // checkMode: true detects missing outputs without writing.
  const checkRoot = makeTempDir(t)
  writeGlyphModule(checkRoot, VALID_GLYPH_SOURCE)
  assert.equal(await generateRepoGlyphs(checkRoot, { checkMode: true }), 2)
  assert.equal(
    readFileSync(
      path.join(checkRoot, 'scripts', 'repo', 'gen', 'glyph.mts'),
      'utf8',
    ).includes('Test mark'),
    true,
  )

  // Non-git directory refuses to write.
  await assert.rejects(
    () => generateRepoGlyphs(checkRoot, { checkMode: false }),
    /Cannot update glyph/,
  )

  // Untracked existing asset refuses to write.
  const untrackedRoot = makeTempDir(t)
  initGitRepo(untrackedRoot)
  writeGlyphModule(untrackedRoot, VALID_GLYPH_SOURCE)
  const untrackedTarget = glyphAssetPath(untrackedRoot, 'inverse')
  mkdirSync(path.dirname(untrackedTarget), { recursive: true })
  writeFileSync(untrackedTarget, '<svg/>')
  await assert.rejects(
    () => generateRepoGlyphs(untrackedRoot),
    /Cannot update glyph/,
  )

  // Gitignored existing asset (clean git status, untracked by ls-files) refuses to write.
  const ignoredRoot = makeTempDir(t)
  initGitRepo(ignoredRoot)
  writeGlyphModule(ignoredRoot, VALID_GLYPH_SOURCE)
  writeFileSync(path.join(ignoredRoot, '.gitignore'), 'assets/repo/\n')
  runGit(ignoredRoot, ['add', '.gitignore', 'scripts'])
  runGit(ignoredRoot, ['commit', '-m', 'init'])
  const ignoredTarget = glyphAssetPath(ignoredRoot, 'inverse')
  mkdirSync(path.dirname(ignoredTarget), { recursive: true })
  writeFileSync(ignoredTarget, '<svg/>')
  await assert.rejects(
    () => generateRepoGlyphs(ignoredRoot),
    /Cannot update glyph/,
  )

  // Clean git repo generates both SVGs, then subsequent runs report 0 changes.
  const repoRoot = makeTempDir(t)
  initGitRepo(repoRoot)
  writeGlyphModule(repoRoot, VALID_GLYPH_SOURCE)
  runGit(repoRoot, ['add', 'scripts'])
  runGit(repoRoot, ['commit', '-m', 'add glyph'])

  assert.equal(await generateRepoGlyphs(repoRoot), 2)
  const inverseSvg = readFileSync(glyphAssetPath(repoRoot, 'inverse'), 'utf8')
  const transparentSvg = readFileSync(
    glyphAssetPath(repoRoot, 'transparent'),
    'utf8',
  )
  assert.ok(inverseSvg.includes('socket-brand-plate'))
  assert.ok(transparentSvg.includes('socket-brand-gradient'))

  assert.equal(await generateRepoGlyphs(repoRoot), 0)
  assert.equal(await generateRepoGlyphs(repoRoot, { checkMode: true }), 0)

  // Cleanly tracked stale asset is updated (only the 1 stale variant).
  writeFileSync(glyphAssetPath(repoRoot, 'transparent'), '<svg/>')
  runGit(repoRoot, ['add', 'assets'])
  runGit(repoRoot, ['commit', '-m', 'stale asset'])

  assert.equal(await generateRepoGlyphs(repoRoot), 1)
  assert.equal(
    readFileSync(glyphAssetPath(repoRoot, 'transparent'), 'utf8'),
    transparentSvg,
  )
})
