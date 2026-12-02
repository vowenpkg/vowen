import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  canonicalReceiptPath,
  readCanonicalReceipt,
  validateCanonicalRecipe,
} from '../../../../../../../template/base/universal/.git-hooks/_shared/canonical/receipt.mts'

const SHA1 = 'a'.repeat(40)
const SHA256 = 'b'.repeat(64)

function validRecipe(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    memberHead: SHA1,
    producerRoot: '/tmp/vowen-producer',
    patches: [
      {
        commit: SHA1,
        sourcePath: 'template/base/universal/CLAUDE.md',
        targetPath: 'CLAUDE.md',
      },
    ],
    ...overrides,
  }
}

test('validateCanonicalRecipe accepts valid SHA-1 and SHA-256 recipes with optional step fields', () => {
  const basic = validateCanonicalRecipe(validRecipe())
  assert.ok(basic)
  assert.equal(basic.version, 1)

  const extended = validateCanonicalRecipe(
    validRecipe({
      memberHead: SHA256,
      patches: [
        {
          commit: SHA256,
          sourcePath: 'template/mono/package.json',
          targetPath: 'package.json',
          hunks: [0, 2],
          application: 'unique-replacement',
        },
      ],
    }),
  )
  assert.ok(extended)
  assert.equal(extended.patches[0]?.application, 'unique-replacement')
})

test('validateCanonicalRecipe rejects invalid recipe shapes, SHAs, paths, and steps', () => {
  assert.equal(validateCanonicalRecipe(null), undefined)
  assert.equal(validateCanonicalRecipe([]), undefined)
  assert.equal(validateCanonicalRecipe('recipe'), undefined)
  assert.equal(validateCanonicalRecipe(validRecipe({ version: 2 })), undefined)
  assert.equal(
    validateCanonicalRecipe(validRecipe({ memberHead: 'not-a-sha' })),
    undefined,
  )
  assert.equal(
    validateCanonicalRecipe(validRecipe({ producerRoot: 'relative/path' })),
    undefined,
  )
  assert.equal(
    validateCanonicalRecipe(validRecipe({ producerRoot: '/tmp/bad\0root' })),
    undefined,
  )
  assert.equal(
    validateCanonicalRecipe(validRecipe({ patches: 'not-array' })),
    undefined,
  )
  assert.equal(validateCanonicalRecipe(validRecipe({ patches: [] })), undefined)
  assert.equal(
    validateCanonicalRecipe(
      validRecipe({
        patches: Array.from({ length: 65 }, () => ({
          commit: SHA1,
          sourcePath: 'template/base/universal/a.txt',
          targetPath: 'a.txt',
        })),
      }),
    ),
    undefined,
  )

  for (const badStep of [
    null,
    {
      commit: SHA1,
      sourcePath: 'template/base/universal/a.txt',
      targetPath: 'a.txt',
      application: 'fuzzy',
    },
    {
      commit: SHA1,
      sourcePath: 'template/base/universal/a.txt',
      targetPath: 'a.txt',
      hunks: [-1],
    },
    {
      commit: 'short',
      sourcePath: 'template/base/universal/a.txt',
      targetPath: 'a.txt',
    },
    {
      commit: SHA1,
      sourcePath: '../escape.txt',
      targetPath: 'escape.txt',
    },
    {
      commit: SHA1,
      sourcePath: 'template/base/universal/a.txt',
      targetPath: '../a.txt',
    },
    {
      commit: SHA1,
      sourcePath: 'template/base/universal/other.txt',
      targetPath: 'a.txt',
    },
  ]) {
    assert.equal(
      validateCanonicalRecipe(validRecipe({ patches: [badStep] })),
      undefined,
    )
  }
})

test('canonicalReceiptPath resolves git-path output and returns undefined on git failure or empty output', () => {
  assert.equal(
    canonicalReceiptPath('/tmp/repo', () => ({
      status: 0,
      stdout: Buffer.from('.git/vowen/canonical-patch-receipt.json\n'),
    })),
    path.resolve('/tmp/repo', '.git/vowen/canonical-patch-receipt.json'),
  )
  assert.equal(
    canonicalReceiptPath('/tmp/repo', () => ({
      status: 0,
      stdout: Buffer.from('   \n'),
    })),
    undefined,
  )
  assert.equal(
    canonicalReceiptPath('/tmp/repo', () => ({
      status: 1,
      stdout: Buffer.alloc(0),
    })),
    undefined,
  )
})

test('readCanonicalReceipt reads valid receipts and ignores missing, oversized, invalid, or non-git receipts', t => {
  const nonGitDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-non-git-'))
  t.after(() => rmSync(nonGitDir, { recursive: true, force: true }))
  assert.equal(readCanonicalReceipt(nonGitDir), undefined)

  const repoDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-receipt-repo-'))
  t.after(() => rmSync(repoDir, { recursive: true, force: true }))
  execFileSync('git', ['init', '-b', 'main', repoDir])

  const receiptPath = canonicalReceiptPath(repoDir)
  assert.ok(receiptPath)
  assert.equal(readCanonicalReceipt(repoDir), undefined)

  mkdirSync(path.dirname(receiptPath), { recursive: true })
  writeFileSync(receiptPath, '{invalid json')
  assert.equal(readCanonicalReceipt(repoDir), undefined)

  writeFileSync(receiptPath, ' '.repeat(65_537))
  assert.equal(readCanonicalReceipt(repoDir), undefined)

  const expected = validRecipe()
  writeFileSync(receiptPath, JSON.stringify(expected))
  assert.deepEqual(readCanonicalReceipt(repoDir), expected)
})
