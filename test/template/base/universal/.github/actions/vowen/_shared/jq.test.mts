import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  resolveExtends,
  walkKeys,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/jq.mts'

const jqPath = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/jq.mts',
    import.meta.url,
  ),
)

test('walkKeys traverses nested objects and returns undefined when hitting non-objects', () => {
  const data = { a: { b: { c: 'found', n: 0, flag: false } } }
  assert.equal(walkKeys(data, ['a', 'b', 'c']), 'found')
  assert.equal(walkKeys(data, ['a', 'b', 'n']), 0)
  assert.equal(walkKeys(data, ['a', 'b', 'flag']), false)
  assert.deepEqual(walkKeys(data, []), data)
  assert.equal(walkKeys(data, ['a', 'b', 'c', 'd']), undefined)
  assert.equal(walkKeys(null, ['a']), undefined)
  assert.equal(walkKeys('primitive', ['a']), undefined)
})

test('resolveExtends merges string/array extends chains and rejects circular or missing bases', t => {
  assert.equal(resolveExtends(null, '/virtual/a.json'), null)
  assert.equal(resolveExtends('raw', '/virtual/a.json'), 'raw')

  const noExtends = { tools: { jq: '1.7' } }
  assert.equal(resolveExtends(noExtends, '/virtual/a.json'), noExtends)
  assert.deepEqual(
    resolveExtends({ extends: [123, null] }, '/virtual/a.json'),
    { extends: [123, null] },
  )

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-jq-extends-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const base1 = path.join(dir, 'base1.json')
  const base2 = path.join(dir, 'base2.json')
  const mid = path.join(dir, 'mid.json')
  const leaf = path.join(dir, 'leaf.json')
  const emptyBase = path.join(dir, 'empty-base.json')
  const emptyToolsLeaf = path.join(dir, 'empty-tools-leaf.json')

  writeFileSync(base1, JSON.stringify({ tools: { a: { v: 1 }, b: { v: 1 } } }))
  writeFileSync(base2, JSON.stringify({ tools: { b: { v: 2 }, c: { v: 2 } } }))
  writeFileSync(
    mid,
    JSON.stringify({ extends: './base1.json', tools: { d: { v: 3 } } }),
  )
  writeFileSync(
    leaf,
    JSON.stringify({
      extends: ['./mid.json', './base2.json', 42],
      tools: { b: { v: 99 } },
    }),
  )
  writeFileSync(emptyBase, JSON.stringify(null))
  writeFileSync(
    emptyToolsLeaf,
    JSON.stringify({ extends: './empty-base.json' }),
  )

  const merged = resolveExtends(
    JSON.parse(
      `{"extends":["./mid.json","./base2.json"],"tools":{"b":{"v":99}}}`,
    ),
    leaf,
  ) as { tools: Record<string, { v: number }> }
  assert.deepEqual(merged.tools, {
    a: { v: 1 },
    b: { v: 99 },
    c: { v: 2 },
    d: { v: 3 },
  })

  const emptyMerged = resolveExtends(
    JSON.parse(`{"extends":"./empty-base.json"}`),
    emptyToolsLeaf,
  ) as { tools: Record<string, unknown> }
  assert.deepEqual(emptyMerged.tools, {})

  const cycleA = path.join(dir, 'cycle-a.json')
  const cycleB = path.join(dir, 'cycle-b.json')
  writeFileSync(cycleA, JSON.stringify({ extends: './cycle-b.json' }))
  writeFileSync(cycleB, JSON.stringify({ extends: './cycle-a.json' }))
  assert.throws(
    () => resolveExtends(JSON.parse(`{"extends":"./cycle-b.json"}`), cycleA),
    /circular extends chain/,
  )

  const broken = path.join(dir, 'broken.json')
  assert.throws(
    () =>
      resolveExtends(JSON.parse(`{"extends":"./missing-base.json"}`), broken),
    /extends target unreadable/,
  )
})

test('CLI reads files and stdin, resolves extends, prints strings/JSON, and exits 1 on empty/missing', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-jq-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const basePath = path.join(dir, 'base.json')
  const childPath = path.join(dir, 'child.json')
  writeFileSync(basePath, JSON.stringify({ tools: { zizmor: { ver: '1.0' } } }))
  writeFileSync(
    childPath,
    JSON.stringify({
      extends: './base.json',
      empty: '',
      tools: { pnpm: { ver: '10.1' } },
    }),
  )

  const strRes = spawnSync(
    process.execPath,
    [jqPath, childPath, 'tools', 'zizmor', 'ver'],
    { encoding: 'utf8' },
  )
  assert.equal(strRes.status, 0, strRes.stderr)
  assert.equal(strRes.stdout, '1.0\n')

  const objRes = spawnSync(
    process.execPath,
    [jqPath, childPath, 'tools', 'pnpm'],
    { encoding: 'utf8' },
  )
  assert.equal(objRes.status, 0, objRes.stderr)
  assert.equal(objRes.stdout, '{"ver":"10.1"}\n')

  const stdinRes = spawnSync(process.execPath, [jqPath, '-', 'nested', 'key'], {
    encoding: 'utf8',
    input: JSON.stringify({ nested: { key: 'from-stdin' } }),
  })
  assert.equal(stdinRes.status, 0, stdinRes.stderr)
  assert.equal(stdinRes.stdout, 'from-stdin\n')

  const emptyRes = spawnSync(process.execPath, [jqPath, childPath, 'empty'], {
    encoding: 'utf8',
  })
  assert.equal(emptyRes.status, 1)

  const missingRes = spawnSync(
    process.execPath,
    [jqPath, childPath, 'does', 'not', 'exist'],
    { encoding: 'utf8' },
  )
  assert.equal(missingRes.status, 1)

  const noArgvRes = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `const m = await import(${JSON.stringify(pathToFileURL(jqPath).href)}); console.log(m.walkKeys({ a: 'ok' }, ['a']));`,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(noArgvRes.status, 0, noArgvRes.stderr)
  assert.equal(noArgvRes.stdout, 'ok\n')

  const missingArgvRes = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `process.argv[1] = ${JSON.stringify(path.join(dir, 'missing-entry.mjs'))}; const m = await import(${JSON.stringify(pathToFileURL(jqPath).href)}); console.log(m.walkKeys({ a: 'ok2' }, ['a']));`,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(missingArgvRes.status, 0, missingArgvRes.stderr)
  assert.equal(missingArgvRes.stdout, 'ok2\n')
})
