import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  auditHookDocumentation,
  auditHookReadme,
} from '../../../../.vowen/scripts/lib/audit-hook-documentation.mts'
import type { Finding } from '../../../../.vowen/scripts/lib/audit-hook-documentation.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-hook-doc-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('auditHookReadme flags missing and short README files and accepts >= 100 chars', t => {
  const dir = makeTempDir(t)
  const missingReadme = path.join(dir, 'missing', 'README.md')
  const missingFindings: Finding[] = []
  auditHookReadme(missingReadme, 'my-hook', missingFindings)
  assert.deepEqual(missingFindings, [
    {
      category: 'hook',
      msg: 'missing README.md',
      severity: 'warn',
      target: 'my-hook',
    },
  ])

  const shortReadme = path.join(dir, 'short-README.md')
  writeFileSync(shortReadme, '   Too short.   \n', 'utf8')
  const shortFindings: Finding[] = []
  auditHookReadme(shortReadme, 'my-hook', shortFindings)
  assert.deepEqual(shortFindings, [
    {
      category: 'hook',
      msg: 'README.md is very short (10 chars)',
      severity: 'warn',
      target: 'my-hook',
    },
  ])

  const longReadme = path.join(dir, 'long-README.md')
  writeFileSync(longReadme, 'x'.repeat(100), 'utf8')
  const okFindings: Finding[] = []
  auditHookReadme(longReadme, 'my-hook', okFindings)
  assert.deepEqual(okFindings, [])
})

test('auditHookDocumentation delegates to auditHookReadme when no leading @hook-doc marker exists', t => {
  const root = makeTempDir(t)
  const readme = path.join(root, 'README.md')
  const findings: Finding[] = []

  // Marker after the first statement must be ignored.
  const source = `
    export const value = 1
    // @hook-doc docs/vowen/agents.md/valid.md
  `
  auditHookDocumentation(readme, source, root, 'hook-a', findings)
  assert.deepEqual(findings, [
    {
      category: 'hook',
      msg: 'missing README.md',
      severity: 'warn',
      target: 'hook-a',
    },
  ])
})

test('auditHookDocumentation validates single canonical @hook-doc target and rejects invalid cases', t => {
  const root = makeTempDir(t)
  const outside = makeTempDir(t)
  const readme = path.join(root, 'README.md')

  const validDocRel = 'docs/vowen/agents.md/nested/guidance.md'
  const validDocAbs = path.join(root, validDocRel)
  mkdirSync(path.dirname(validDocAbs), { recursive: true })
  writeFileSync(validDocAbs, 'd'.repeat(120), 'utf8')

  const repoDocRel = 'docs/repo/agents.md/local.md'
  const repoDocAbs = path.join(root, repoDocRel)
  mkdirSync(path.dirname(repoDocAbs), { recursive: true })
  writeFileSync(repoDocAbs, 'r'.repeat(100), 'utf8')

  // Valid JSDoc comment with leading star.
  const validFindings: Finding[] = []
  auditHookDocumentation(
    readme,
    `/**\n * @hook-doc ${validDocRel}\n */\nexport const ok = true\n`,
    root,
    'hook-valid',
    validFindings,
  )
  assert.deepEqual(validFindings, [])

  // Valid line comment in file with no statements.
  const commentOnlyFindings: Finding[] = []
  auditHookDocumentation(
    readme,
    `// @hook-doc ${repoDocRel}\n`,
    root,
    'hook-comment-only',
    commentOnlyFindings,
  )
  assert.deepEqual(commentOnlyFindings, [])

  // Empty reference.
  const emptyFindings: Finding[] = []
  auditHookDocumentation(
    readme,
    `// @hook-doc   \nexport const x = 1\n`,
    root,
    'hook-empty',
    emptyFindings,
  )
  assert.equal(emptyFindings[0]?.msg, 'invalid @hook-doc reference: (empty)')

  // Multiple markers.
  const multiFindings: Finding[] = []
  auditHookDocumentation(
    readme,
    `// @hook-doc ${validDocRel}\n// @hook-doc ${repoDocRel}\nexport const x = 1\n`,
    root,
    'hook-multi',
    multiFindings,
  )
  assert.equal(
    multiFindings[0]?.msg,
    `invalid @hook-doc reference: ${validDocRel}`,
  )

  // Non-canonical reference (anchor/URL/other path).
  const badRefFindings: Finding[] = []
  auditHookDocumentation(
    readme,
    `// @hook-doc ${validDocRel}#section\nexport const x = 1\n`,
    root,
    'hook-bad-ref',
    badRefFindings,
  )
  assert.equal(
    badRefFindings[0]?.msg,
    `invalid @hook-doc reference: ${validDocRel}#section`,
  )

  // Missing target file.
  const missingTargetFindings: Finding[] = []
  auditHookDocumentation(
    readme,
    `// @hook-doc docs/vowen/agents.md/does-not-exist.md\nexport const x = 1\n`,
    root,
    'hook-missing-target',
    missingTargetFindings,
  )
  assert.equal(
    missingTargetFindings[0]?.msg,
    'invalid @hook-doc reference: docs/vowen/agents.md/does-not-exist.md',
  )

  // Short target file (< 100 chars).
  const shortDocRel = 'docs/vowen/agents.md/short.md'
  writeFileSync(path.join(root, shortDocRel), 'short', 'utf8')
  const shortTargetFindings: Finding[] = []
  auditHookDocumentation(
    readme,
    `// @hook-doc ${shortDocRel}\nexport const x = 1\n`,
    root,
    'hook-short-target',
    shortTargetFindings,
  )
  assert.equal(
    shortTargetFindings[0]?.msg,
    `invalid @hook-doc reference: ${shortDocRel}`,
  )

  // Directory at target path (statSync(target).isFile() === false).
  const dirDocRel = 'docs/vowen/agents.md/dir.md'
  mkdirSync(path.join(root, dirDocRel), { recursive: true })
  const dirTargetFindings: Finding[] = []
  auditHookDocumentation(
    readme,
    `// @hook-doc ${dirDocRel}\nexport const x = 1\n`,
    root,
    'hook-dir-target',
    dirTargetFindings,
  )
  assert.equal(
    dirTargetFindings[0]?.msg,
    `invalid @hook-doc reference: ${dirDocRel}`,
  )

  // Symlink escaping root.
  const externalFile = path.join(outside, 'secret.md')
  writeFileSync(externalFile, 's'.repeat(150), 'utf8')
  const escapeRel = 'docs/vowen/agents.md/escape.md'
  symlinkSync(externalFile, path.join(root, escapeRel))
  const escapeFindings: Finding[] = []
  auditHookDocumentation(
    readme,
    `// @hook-doc ${escapeRel}\nexport const x = 1\n`,
    root,
    'hook-escape',
    escapeFindings,
  )
  assert.equal(
    escapeFindings[0]?.msg,
    `invalid @hook-doc reference: ${escapeRel}`,
  )
})
