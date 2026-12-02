import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'

import {
  isAllowlisted,
  loadAllowlist,
  readAllowlistArray,
  resolveAllowlistConfigPath,
  snippetHash,
  toAllowlistEntry,
} from '../../../../../.vowen/scripts/check/paths/allowlist.mts'
import type { Finding } from '../../../../../.vowen/scripts/check/paths/types.mts'

function writeRepoFile(
  repoRoot: string,
  relPath: string,
  content: string,
): string {
  const abs = path.join(repoRoot, relPath)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
  return abs
}

function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    rule: 'A',
    file: 'scripts/vowen/example.mts',
    line: 42,
    snippet: "const p = path.join(root, 'a', 'b')",
    message: 'Un-canonical path',
    fix: 'Use path helper',
    ...overrides,
  }
}

describe('resolveAllowlistConfigPath', () => {
  it('prefers .config/repo/vowen.json over loose and legacy dotfiles', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-allowlist-resolve-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.equal(resolveAllowlistConfigPath(dir), undefined)

    const legacy = writeRepoFile(dir, '.vowen.json', '{}')
    assert.equal(resolveAllowlistConfigPath(dir), legacy)

    const loose = writeRepoFile(dir, '.config/vowen.json', '{}')
    assert.equal(resolveAllowlistConfigPath(dir), loose)

    const canonical = writeRepoFile(dir, '.config/repo/vowen.json', '{}')
    assert.equal(resolveAllowlistConfigPath(dir), canonical)
  })
})

describe('readAllowlistArray', () => {
  it('returns undefined when file is missing, unreadable, malformed JSON, or lacks pathsAllowlist', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-allowlist-read-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.equal(readAllowlistArray(path.join(dir, 'missing.json')), undefined)

    // Directory path triggers readFileSync EISDIR catch.
    const dirPath = path.join(dir, 'subdir')
    mkdirSync(dirPath)
    assert.equal(readAllowlistArray(dirPath), undefined)

    const badJson = writeRepoFile(dir, 'bad.json', '{not valid json')
    assert.equal(readAllowlistArray(badJson), undefined)

    const noKey = writeRepoFile(dir, 'empty.json', '{"other": true}')
    assert.equal(readAllowlistArray(noKey), undefined)
  })

  it('logs to stderr and returns undefined when pathsAllowlist is not an array', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-allowlist-shape-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const stderrChunks: string[] = []
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    })

    const badShape = writeRepoFile(
      dir,
      'bad-shape.json',
      JSON.stringify({ pathsAllowlist: { rule: 'A' } }),
    )
    assert.equal(readAllowlistArray(badShape), undefined)
    assert.equal(stderrChunks.length, 1)
    assert.match(stderrChunks[0]!, /pathsAllowlist in .* must be an array/)
  })

  it('returns the array when pathsAllowlist is valid', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-allowlist-valid-'))
    try {
      const valid = writeRepoFile(
        dir,
        'valid.json',
        JSON.stringify({ pathsAllowlist: [{ reason: 'legacy' }] }),
      )
      assert.deepEqual(readAllowlistArray(valid), [{ reason: 'legacy' }])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('toAllowlistEntry', () => {
  it('rejects non-object entries and entries missing a non-empty reason', t => {
    const stderrChunks: string[] = []
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    })

    assert.equal(toAllowlistEntry(null, 0, 'vowen.json'), undefined)
    assert.equal(toAllowlistEntry('invalid', 1, 'vowen.json'), undefined)
    assert.equal(toAllowlistEntry({}, 2, 'vowen.json'), undefined)
    assert.equal(toAllowlistEntry({ reason: '' }, 3, 'vowen.json'), undefined)
    assert.equal(toAllowlistEntry({ reason: 123 }, 4, 'vowen.json'), undefined)

    assert.equal(stderrChunks.length, 5)
    assert.match(
      stderrChunks[0]!,
      /pathsAllowlist\[0\] in vowen\.json is not an object/,
    )
    assert.match(
      stderrChunks[1]!,
      /pathsAllowlist\[1\] in vowen\.json is not an object/,
    )
    assert.match(
      stderrChunks[2]!,
      /pathsAllowlist\[2\] in vowen\.json missing required `reason`/,
    )
    assert.match(
      stderrChunks[3]!,
      /pathsAllowlist\[3\] in vowen\.json missing required `reason`/,
    )
    assert.match(
      stderrChunks[4]!,
      /pathsAllowlist\[4\] in vowen\.json missing required `reason`/,
    )
  })

  it('copies only correctly typed optional fields', () => {
    const entry = toAllowlistEntry(
      {
        reason: 'justified',
        file: 'foo.mts',
        pattern: 'path.join',
        rule: 'B',
        line: 10,
        snippet_hash: 'abcdef123456',
      },
      0,
      'vowen.json',
    )
    assert.deepEqual(entry, {
      reason: 'justified',
      file: 'foo.mts',
      pattern: 'path.join',
      rule: 'B',
      line: 10,
      snippet_hash: 'abcdef123456',
    })

    const stripped = toAllowlistEntry(
      {
        reason: 'minimal',
        file: 1,
        pattern: false,
        rule: null,
        line: '10',
        snippet_hash: 99,
      },
      1,
      'vowen.json',
    )
    assert.deepEqual(stripped, { reason: 'minimal' })
  })
})

describe('loadAllowlist', () => {
  it('returns [] when config is missing or pathsAllowlist is invalid/absent', t => {
    const dir = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-allowlist-load-empty-'),
    )
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.deepEqual(loadAllowlist(dir), [])

    writeRepoFile(dir, '.config/repo/vowen.json', '{"other": 1}')
    assert.deepEqual(loadAllowlist(dir), [])
  })

  it('filters invalid entries and keeps valid ones from resolved config', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-allowlist-load-mix-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    t.mock.method(process.stderr, 'write', () => true)

    writeRepoFile(
      dir,
      '.config/repo/vowen.json',
      JSON.stringify({
        pathsAllowlist: [
          null,
          { file: 'no-reason.mts' },
          { reason: 'ok', file: 'a.mts', line: 5 },
          { reason: 'ok2', rule: 'C' },
        ],
      }),
    )

    assert.deepEqual(loadAllowlist(dir), [
      { reason: 'ok', file: 'a.mts', line: 5 },
      { reason: 'ok2', rule: 'C' },
    ])
  })
})

describe('snippetHash', () => {
  it('produces a 12-char whitespace-normalized sha256 prefix', () => {
    const h1 = snippetHash('  const   x\n\t=\n  1  ')
    const h2 = snippetHash('const x = 1')
    const h3 = snippetHash('const x = 2')

    assert.equal(h1.length, 12)
    assert.match(h1, /^[0-9a-f]{12}$/)
    assert.equal(h1, h2)
    assert.notEqual(h1, h3)
  })
})

describe('isAllowlisted', () => {
  it('matches rule, file, pattern, line, and snippet_hash filters', () => {
    const finding = makeFinding()
    const hash = snippetHash(finding.snippet)

    assert.equal(isAllowlisted(finding, []), false)

    // Rule mismatch / match
    assert.equal(isAllowlisted(finding, [{ reason: 'r', rule: 'B' }]), false)
    assert.equal(isAllowlisted(finding, [{ reason: 'r', rule: 'A' }]), true)

    // File substring mismatch / match
    assert.equal(
      isAllowlisted(finding, [{ reason: 'r', file: 'other.mts' }]),
      false,
    )
    assert.equal(
      isAllowlisted(finding, [{ reason: 'r', file: 'example.mts' }]),
      true,
    )

    // Pattern substring mismatch / match
    assert.equal(
      isAllowlisted(finding, [{ reason: 'r', pattern: 'path.resolve' }]),
      false,
    )
    assert.equal(
      isAllowlisted(finding, [{ reason: 'r', pattern: 'path.join' }]),
      true,
    )

    // Exact line matching
    assert.equal(isAllowlisted(finding, [{ reason: 'r', line: 42 }]), true)
    assert.equal(isAllowlisted(finding, [{ reason: 'r', line: 43 }]), false)

    // Snippet hash matching
    assert.equal(
      isAllowlisted(finding, [{ reason: 'r', snippet_hash: hash }]),
      true,
    )
    assert.equal(
      isAllowlisted(finding, [{ reason: 'r', snippet_hash: '000000000000' }]),
      false,
    )

    // Empty snippet_hash without line acts as unpinned entry
    assert.equal(
      isAllowlisted(finding, [{ reason: 'r', rule: 'A', snippet_hash: '' }]),
      true,
    )

    // OR semantics when both line and snippet_hash are provided
    assert.equal(
      isAllowlisted(finding, [
        { reason: 'r', line: 42, snippet_hash: '000000000000' },
      ]),
      true,
    )
    assert.equal(
      isAllowlisted(finding, [{ reason: 'r', line: 99, snippet_hash: hash }]),
      true,
    )
    assert.equal(
      isAllowlisted(finding, [
        { reason: 'r', line: 99, snippet_hash: '000000000000' },
      ]),
      false,
    )
  })
})
