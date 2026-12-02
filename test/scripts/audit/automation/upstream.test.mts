import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  lookupUpstream,
  main,
} from '../../../../scripts/audit/automation/upstream.mts'

test('upstream validates required repo and safe source path', async () => {
  await assert.rejects(lookupUpstream({}), /Use --repo/)
  await assert.rejects(
    lookupUpstream({ repo: 'bad/repo/extra', path: 'src/a.ts' }),
    /Use --repo/,
  )
  for (const bad of ['', '.', '..', 'a/../b', 'a//b'])
    await assert.rejects(
      lookupUpstream({ repo: 'owner/repo', path: bad }),
      /Use --repo/,
    )
})

test('upstream resolves ref, encodes source path, and locates a symbol line', async () => {
  const calls: string[][] = []
  const replies = [
    JSON.stringify({ sha: 'resolved-sha' }),
    JSON.stringify({
      type: 'file',
      encoding: 'base64',
      content: Buffer.from('one\ntarget here\nthree').toString('base64'),
      html_url: 'https://github.com/o/r/blob/resolved/file.ts',
    }),
  ]
  const result = await main(
    [
      '--repo',
      'o/r',
      '--ref',
      'release/v1',
      '--path',
      'dir/a b#x.ts',
      '--symbol',
      'target',
    ],
    {
      execFileSync: (_bin: string, args: string[]) => {
        calls.push(args)
        return replies.shift()
      },
      log: () => {},
    },
  )
  assert.equal(result.line, 2)
  assert.equal(result.url, 'https://github.com/o/r/blob/resolved/file.ts#L2')
  assert.equal(calls[0][1], 'repos/o/r/commits/release%2Fv1')
  assert.equal(
    calls[1][1],
    'repos/o/r/contents/dir/a%20b%23x.ts?ref=resolved-sha',
  )
})

test('upstream reports absent symbols and rejects unreadable GitHub content', async () => {
  const replies = [
    JSON.stringify({ sha: 's' }),
    JSON.stringify({
      type: 'file',
      encoding: 'base64',
      content: Buffer.from('abc').toString('base64'),
      html_url: 'https://github/file',
    }),
  ]
  const priorExitCode = process.exitCode
  try {
    const result = await lookupUpstream(
      { repo: 'o/r', path: 'a.ts', symbol: 'missing' },
      { execFileSync: () => replies.shift(), log: () => {} },
    )
    assert.equal(result.line, 0)
    assert.equal(process.exitCode, 1)
  } finally {
    process.exitCode = priorExitCode
  }
  for (const file of [
    { type: 'dir', encoding: 'base64' },
    { type: 'file', encoding: 'utf8' },
  ]) {
    const queue = [JSON.stringify({ sha: 's' }), JSON.stringify(file)]
    await assert.rejects(
      lookupUpstream(
        { repo: 'o/r', path: 'a.ts' },
        { execFileSync: () => queue.shift(), log: () => {} },
      ),
      /Expected a readable source file/,
    )
  }
})

test('upstream docs requires HTTPS and screenshot and invokes renderer only when valid', async () => {
  const base = { repo: 'o/r', path: 'file.ts' }
  const responses = () => [
    JSON.stringify({ sha: 's' }),
    JSON.stringify({
      type: 'file',
      encoding: 'base64',
      content: '',
      html_url: 'https://github/file',
    }),
  ]
  const responder = () => {
    const queue = responses()
    return () => queue.shift()
  }
  await assert.rejects(
    lookupUpstream(
      { ...base, docs: 'http://docs.example', screenshot: 'out.png' },
      { execFileSync: responder(), log: () => {} },
    ),
    /Supply an HTTPS/,
  )
  await assert.rejects(
    lookupUpstream(
      { ...base, docs: 'https://docs.example' },
      { execFileSync: responder(), log: () => {} },
    ),
    /Supply an HTTPS/,
  )
  const calls: unknown[][] = []
  const replies = responses()
  await lookupUpstream(
    { ...base, docs: 'https://docs.example', screenshot: 'out.png' },
    {
      execFileSync: (...args: unknown[]) => {
        calls.push(args)
        return replies.shift()
      },
      log: () => {},
    },
  )
  assert.equal(calls.length, 3)
  assert.deepEqual((calls[2][1] as string[]).slice(-3), [
    'https://docs.example/',
    '--out',
    'out.png',
  ])
})

test('upstream executable rejects malformed CLI options', () => {
  const script = fileURLToPath(
    new URL(
      '../../../../scripts/audit/automation/upstream.mts',
      import.meta.url,
    ),
  )
  const result = spawnSync(process.execPath, [script, '--unknown-option'], {
    encoding: 'utf8',
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Unknown option/)
})
