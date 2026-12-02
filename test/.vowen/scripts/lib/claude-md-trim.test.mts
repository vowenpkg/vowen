import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { MANDATED_PROJECT_DOC_BYTES } from '../../../../.vowen/scripts/ai/client-limits.mts'
import {
  applyClaudeMdTrim,
  dropLastClause,
  normalizeVowenBlock,
  trimVowenBlockToFit,
  VOWEN_BLOCK_MAX_BYTES,
  vowenBlockBounds,
  vowenBlockBytes,
  vowenBlockCapFor,
} from '../../../../.vowen/scripts/lib/claude-md-trim.mts'

const BEGIN = '<!-- <vowen> -->'
const END = '<!-- </vowen> -->'

describe('lib/claude-md-trim', () => {
  describe('vowenBlockBounds and vowenBlockBytes', () => {
    it('locates well-formed blocks and rejects missing or unclosed markers', () => {
      assert.equal(vowenBlockBounds(['# No markers']), undefined)
      assert.equal(vowenBlockBounds([BEGIN, '- bullet']), undefined)
      assert.equal(vowenBlockBounds([END, BEGIN]), undefined)

      const content = ['# Header', BEGIN, '- rule café', END, '# Footer'].join(
        '\n',
      )
      assert.deepEqual(vowenBlockBounds(content.split('\n')), {
        beginIdx: 1,
        endIdx: 3,
      })
      assert.equal(
        vowenBlockBytes(content),
        Buffer.byteLength(`${BEGIN}\n- rule café`, 'utf8'),
      )
      assert.equal(vowenBlockBytes('# No block'), undefined)
    })
  })

  describe('vowenBlockCapFor', () => {
    it('computes block cap from remaining file budget clamped to [0, VOWEN_BLOCK_MAX_BYTES]', () => {
      assert.equal(VOWEN_BLOCK_MAX_BYTES, 30_720)
      assert.equal(vowenBlockCapFor('# No block'), VOWEN_BLOCK_MAX_BYTES)

      const small = `${BEGIN}\n- a\n${END}\noutside`
      assert.equal(vowenBlockCapFor(small), VOWEN_BLOCK_MAX_BYTES)

      const largeOutside = `${BEGIN}\n- a\n${END}\n${'x'.repeat(500)}`
      assert.equal(
        vowenBlockCapFor(largeOutside, { fileBudget: 600 }),
        600 - Buffer.byteLength(`\n${END}\n${'x'.repeat(500)}`, 'utf8'),
      )

      assert.equal(vowenBlockCapFor(largeOutside, { fileBudget: 100 }), 0)
      assert.equal(MANDATED_PROJECT_DOC_BYTES > VOWEN_BLOCK_MAX_BYTES, true)
    })
  })

  describe('dropLastClause', () => {
    it('drops only top-level semicolon clauses while preserving tails and nested delimiters', () => {
      assert.equal(
        dropLastClause(
          '- Primary rule; secondary detail.; (`hook/path`) [topic](docs/vowen/agents.md/x.md) <!-- note - kept -->  ',
        ),
        '- Primary rule. (`hook/path`) [topic](docs/vowen/agents.md/x.md) <!-- note - kept -->  ',
      )

      assert.equal(
        dropLastClause('- First clause; second clause'),
        '- First clause.',
      )

      // Ignores semicolons inside code spans, parens, brackets, braces, or without space.
      assert.equal(
        dropLastClause(
          '- Keep `a; b` and (c; d) and [e; f] and {g; h} and i;j) [topic](docs/vowen/agents.md/x.md)',
        ),
        undefined,
      )

      // Unterminated backtick suppresses later `; ` boundaries.
      assert.equal(
        dropLastClause(
          '- Unterminated `code; ignored; also ignored [topic](docs/vowen/agents.md/x.md)',
        ),
        undefined,
      )

      // Leading semicolon at index 0 is not a trimmable clause boundary.
      assert.equal(dropLastClause('; leading'), undefined)
    })
  })

  describe('normalizeVowenBlock', () => {
    it('strips trailing whitespace and collapses duplicate blank lines only inside the block', () => {
      const noBlock = ['outside   ', '', '']
      assert.equal(normalizeVowenBlock(noBlock), false)

      const clean = [BEGIN, '- line', '', END]
      assert.equal(normalizeVowenBlock(clean), false)

      const dirty = [
        'outside   ',
        '',
        '',
        BEGIN + '   ',
        '- first\t  ',
        '',
        '',
        '',
        '- second',
        END + '   ',
      ]
      assert.equal(normalizeVowenBlock(dirty), true)
      assert.deepEqual(dirty, [
        'outside   ',
        '',
        '',
        BEGIN,
        '- first',
        '',
        '- second',
        END + '   ',
      ])
    })
  })

  describe('trimVowenBlockToFit', () => {
    it('returns unchanged content when block is absent or already under cap', () => {
      const noBlock = '# Plain file\n'
      assert.deepEqual(trimVowenBlockToFit(noBlock, 10), {
        content: noBlock,
        normalized: false,
        trims: [],
      })

      const underCap = `${BEGIN}\n- clean line\n${END}\n`
      assert.deepEqual(trimVowenBlockToFit(underCap, 1000), {
        content: underCap,
        normalized: false,
        trims: [],
      })
    })

    it('drops the fattest trimmable bullet clauses until fitting the cap or exhausting safe trims', () => {
      const shortTrimmable = '- Short; drop [s](docs/repo/agents.md/s.md)'
      const fatTrimmable =
        '- Fat bullet primary rule; extra clause one; extra clause two [f](docs/vowen/agents.md/f.md)'
      const untrimmableDoc =
        '- Single clause without semicolon [u](docs/vowen/agents.md/u.md)'
      const nonDoc = '- Non-doc bullet with semicolon; not trimmable'

      const content = [
        BEGIN,
        nonDoc,
        untrimmableDoc,
        shortTrimmable,
        fatTrimmable,
        END,
      ].join('\n')

      // Cap chosen so dropping one clause from fatTrimmable fits, or two fits.
      const oneTrimmedFat = dropLastClause(fatTrimmable)!
      const targetCap = Buffer.byteLength(
        [BEGIN, nonDoc, untrimmableDoc, shortTrimmable, oneTrimmedFat].join(
          '\n',
        ),
        'utf8',
      )

      const fitResult = trimVowenBlockToFit(content, targetCap)
      assert.equal(fitResult.trims.length, 1)
      assert.deepEqual(fitResult.trims[0], {
        after: oneTrimmedFat,
        before: fatTrimmable,
        line: 4,
      })

      // Impossible cap: trims all safe clauses and then stops at fattestIdx === -1.
      const exhausted = trimVowenBlockToFit(content, 10)
      assert.equal(exhausted.trims.length, 3)

      // Pathological single-line block with more clauses than block lines exits at maxIterations.
      const multiClause = `${BEGIN}\n- A; B; C; D [m](docs/vowen/agents.md/m.md)\n${END}`
      const iterBound = trimVowenBlockToFit(multiClause, 10)
      assert.equal(iterBound.trims.length, 2)
    })
  })

  describe('applyClaudeMdTrim', () => {
    it('skips missing and unchanged files, and updates modified/locked files in place', t => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'claude-md-trim-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))

      const missingFile = path.join(dir, 'MISSING.md')
      const unchangedFile = path.join(dir, 'UNCHANGED.md')
      const normalizedOnlyFile = path.join(dir, 'NORMALIZED.md')
      const trimmedFile = path.join(dir, 'TRIMMED.md')
      const defaultCapFile = path.join(dir, 'DEFAULT.md')

      writeFileSync(unchangedFile, `${BEGIN}\n- ok\n${END}\n`, 'utf8')
      writeFileSync(
        normalizedOnlyFile,
        `${BEGIN}\n- ok   \n\n\n${END}\n`,
        'utf8',
      )
      chmodSync(normalizedOnlyFile, 0o444)

      const fat =
        '- Main rule; redundant explanation [x](docs/vowen/agents.md/x.md)'
      writeFileSync(trimmedFile, `${BEGIN}\n${fat}\n${END}\n`, 'utf8')

      // Over default cap (~30KB) using default vowenBlockCapFor(original) path.
      const bigBullet = `- Big; ${'detail '.repeat(5000)} [b](docs/vowen/agents.md/b.md)`
      writeFileSync(defaultCapFile, `${BEGIN}\n${bigBullet}\n${END}\n`, 'utf8')

      const explicitResults = applyClaudeMdTrim(
        [missingFile, unchangedFile, normalizedOnlyFile, trimmedFile],
        Buffer.byteLength(`${BEGIN}\n${dropLastClause(fat)!}`, 'utf8'),
      )
      assert.deepEqual(explicitResults, [
        { file: normalizedOnlyFile, normalized: true, trims: [] },
        {
          file: trimmedFile,
          normalized: false,
          trims: [
            {
              after: dropLastClause(fat)!,
              before: fat,
              line: 1,
            },
          ],
        },
      ])
      assert.equal(
        readFileSync(normalizedOnlyFile, 'utf8'),
        `${BEGIN}\n- ok\n\n${END}\n`,
      )

      const defaultResults = applyClaudeMdTrim([defaultCapFile])
      assert.equal(defaultResults.length, 1)
      assert.equal(defaultResults[0]?.trims.length, 1)
    })
  })
})
