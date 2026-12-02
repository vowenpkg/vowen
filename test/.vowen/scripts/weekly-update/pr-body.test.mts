import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildEntry,
  composePrBody,
  dropEntryForDate,
  endOfBlock,
  entryHeading,
  prependEntry,
} from '../../../../.vowen/scripts/weekly-update/pr-body.mts'

test('entryHeading formats the dated summary prefix', () => {
  assert.equal(entryHeading('2026-08-04'), '<summary>2026-08-04 —')
})

test('buildEntry renders dependency table and optional nested commits fold', () => {
  const withAll = buildEntry({
    commits: ['chore(deps): update lockfile', 'chore(deps): bump vitest'],
    date: '2026-08-04',
    depTable:
      '| package | from | to |\n| --- | --- | --- |\n| `vitest` | 1.0.0 | 1.1.0 |',
    note: '1 updated',
    runUrl: 'https://example.test/runs/1',
  })
  assert.equal(
    withAll,
    [
      '<details>',
      '<summary>2026-08-04 — <a href="https://example.test/runs/1">run</a> · 1 updated</summary>',
      '',
      '| package | from | to |',
      '| --- | --- | --- |',
      '| `vitest` | 1.0.0 | 1.1.0 |',
      '',
      '<details>',
      '<summary>commits</summary>',
      '',
      'chore(deps): update lockfile',
      'chore(deps): bump vitest',
      '',
      '</details>',
      '',
      '</details>',
    ].join('\n'),
  )

  const emptyDeltaNoCommits = buildEntry({
    commits: [],
    date: '2026-08-05',
    depTable: '',
    note: 'no dependency changes',
    runUrl: 'https://example.test/runs/2',
  })
  assert.equal(
    emptyDeltaNoCommits,
    [
      '<details>',
      '<summary>2026-08-05 — <a href="https://example.test/runs/2">run</a> · no dependency changes</summary>',
      '',
      '_No dependency ranges changed in this run._',
      '',
      '</details>',
    ].join('\n'),
  )
})

test('endOfBlock balances nested details tags and returns -1 when unclosed', () => {
  const nested =
    'prefix <details><summary>a</summary><details>inner</details></details> suffix'
  const start = nested.indexOf('<details>')
  const end = endOfBlock(nested, start)
  assert.equal(
    nested.slice(start, end),
    '<details><summary>a</summary><details>inner</details></details>',
  )

  assert.equal(endOfBlock('<details>no close tag', 0), -1)
  assert.equal(endOfBlock('<details><details></details>', 0), -1)
  assert.equal(endOfBlock('anything', 100), -1)
})

test('dropEntryForDate removes matching block and ignores missing or malformed blocks', () => {
  const entryA = buildEntry({
    commits: ['chore: a'],
    date: '2026-08-04',
    depTable: '| a | 1 | 2 |',
    note: '1 updated',
    runUrl: 'https://example.test/1',
  })
  const entryB = buildEntry({
    commits: [],
    date: '2026-08-03',
    depTable: '| b | 1 | 2 |',
    note: '1 updated',
    runUrl: 'https://example.test/0',
  })
  const body = `## Intro\n\n${entryA}\n\n${entryB}\n`

  const dropped = dropEntryForDate(body, '2026-08-04')
  assert.equal(dropped, `## Intro\n\n${entryB}\n`)

  assert.equal(dropEntryForDate(body, '2099-01-01'), body)

  const orphanSummary = `${entryHeading('2026-08-04')} orphan</summary>`
  assert.equal(dropEntryForDate(orphanSummary, '2026-08-04'), orphanSummary)

  const unclosedBlock = `<details>\n${entryHeading('2026-08-04')} open</summary>`
  assert.equal(dropEntryForDate(unclosedBlock, '2026-08-04'), unclosedBlock)
})

test('prependEntry inserts before first details or appends when none exist', () => {
  const entry = '<details>\n<summary>new</summary>\n</details>'

  assert.equal(prependEntry('## Intro   \n\n', entry), `## Intro\n\n${entry}\n`)

  const existing = '## Intro\n\n<details>\n<summary>old</summary>\n</details>\n'
  assert.equal(
    prependEntry(existing, entry),
    `## Intro\n\n${entry}\n\n<details>\n<summary>old</summary>\n</details>\n`,
  )
})

test('composePrBody handles initial run, subsequent run, and same-day replacement', () => {
  const entry1 = buildEntry({
    commits: ['chore: first'],
    date: '2026-08-04',
    depTable: '| a | 1 | 2 |',
    note: '1 updated',
    runUrl: 'https://example.test/1',
  })
  const first = composePrBody({
    base: 'main',
    date: '2026-08-04',
    entry: entry1,
    previous: undefined,
  })
  assert.match(first, /^## Rolling dependency update/u)
  assert.match(first, /rebuilt from `main` on every run/u)
  assert.ok(first.includes(entry1))

  const entry1Updated = buildEntry({
    commits: ['chore: rerun'],
    date: '2026-08-04',
    depTable: '| a | 1 | 3 |',
    note: '1 updated',
    runUrl: 'https://example.test/2',
  })
  const sameDay = composePrBody({
    base: 'main',
    date: '2026-08-04',
    entry: entry1Updated,
    previous: first,
  })
  assert.ok(!sameDay.includes('https://example.test/1'))
  assert.ok(sameDay.includes('https://example.test/2'))

  const entry2 = buildEntry({
    commits: [],
    date: '2026-08-11',
    depTable: '| b | 2 | 3 |',
    note: '1 updated',
    runUrl: 'https://example.test/3',
  })
  const nextWeek = composePrBody({
    base: 'main',
    date: '2026-08-11',
    entry: entry2,
    previous: sameDay,
  })
  assert.ok(nextWeek.indexOf('2026-08-11') < nextWeek.indexOf('2026-08-04'))
})
