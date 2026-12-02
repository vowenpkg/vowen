import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { contracts } from '../../../scripts/quality/contracts.mts'
import {
  generate,
  root as repoRoot,
  summarizeGenerated,
} from '../../../scripts/quality/gen-tests.mts'

test('generated test summaries expose only stable fixture metadata', () => {
  assert.deepEqual(
    summarizeGenerated([
      {
        id: 'strings/lines',
        filename: 'strings-lines-1.test.mts',
        cases: 64,
        fixtures: [{ input: 'a' }],
        testTemplate: 'generated test source',
      },
    ]),
    [{ id: 'strings/lines', filename: 'strings-lines-1.test.mts', cases: 64 }],
  )
})

test('generate writes deterministic formatted fixtures into the requested directory', t => {
  const directory = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-generated-tests-'),
  )
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const previousFormatter = process.env.VOWEN_OXFMT
  process.env.VOWEN_OXFMT = path.resolve('node_modules/.bin/oxfmt')
  t.after(() => {
    if (previousFormatter === undefined) {
      delete process.env.VOWEN_OXFMT
    } else {
      process.env.VOWEN_OXFMT = previousFormatter
    }
  })

  const generated = generate({ seed: 17, rounds: 2, directory })
  assert.equal(generated.length, contracts.length)
  assert.deepEqual(
    readdirSync(directory).toSorted(),
    generated.map(entry => entry.filename).toSorted(),
  )
  assert.deepEqual(
    summarizeGenerated(generated),
    generated.map(({ id, filename, cases }) => ({ id, filename, cases })),
  )
  for (const entry of generated) {
    assert.equal(entry.cases, 2)
    assert.ok(entry.filename.startsWith(`${entry.id.replaceAll('/', '-')}-17-`))
    assert.match(entry.filename, /-[a-f0-9]{16}\.test\.mts$/)
    const file = readFileSync(path.join(directory, entry.filename), 'utf8')
    assert.match(file, /from ['"]\.\.\//)
    assert.match(file, /test\(/)
    if (entry.id === 'run-arguments') {
      assert.match(file, /timeout: 20_?000/)
      assert.match(file, /timeout: 30_?000/)
    }
  }

  const repeated = generate({ seed: 17, rounds: 2, directory })
  assert.deepEqual(summarizeGenerated(repeated), summarizeGenerated(generated))
})

test('generate validates seed and round bounds before creating output', t => {
  const parent = mkdtempSync(path.join(os.tmpdir(), 'vowen-generated-invalid-'))
  const directory = path.join(parent, 'out')
  t.after(() => rmSync(parent, { recursive: true, force: true }))
  assert.throws(() => generate({ seed: -1, directory }), /seed must be uint32/)
  assert.throws(
    () => generate({ rounds: 0, directory }),
    /rounds must be 1\.\.10000/,
  )
  assert.equal(readdirSync(parent).includes('out'), false)
})

test('generate-tests CLI validates arguments and writes fixtures and summary', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-generate-cli-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const script = fileURLToPath(
    new URL('../../../scripts/quality/gen-tests.mts', import.meta.url),
  )

  for (const badArgs of [['bad'], ['1', '2', '3']]) {
    const failed = spawnSync(process.execPath, [script, ...badArgs], {
      encoding: 'utf8',
    })
    assert.equal(failed.status, 1)
    assert.match(
      failed.stderr,
      /Expected at most two nonnegative integers: seed and rounds/,
    )
  }

  const fsMock = path.join(tmp, 'fs-mock.mjs')
  const preload = path.join(tmp, 'preload.mjs')
  const outRoot = path.join(tmp, 'out')
  writeFileSync(
    fsMock,
    `import * as realFs from 'node:fs'
import path from 'node:path'
const repoRoot = ${JSON.stringify(repoRoot)}
const outRoot = ${JSON.stringify(outRoot)}
const mapTarget = target => {
  const resolved = path.resolve(target)
  const rel = path.relative(repoRoot, resolved)
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
    return path.join(outRoot, rel)
  }
  return target
}
export * from 'node:fs'
export function mkdirSync(target, options) {
  return realFs.mkdirSync(mapTarget(target), options)
}
export function writeFileSync(target, data, options) {
  return realFs.writeFileSync(mapTarget(target), data, options)
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.endsWith('/scripts/quality/gen-tests.mts') &&
      specifier === 'node:fs'
    ) {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(fsMock).href)},
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const envWithoutFormatter = { ...process.env }
  delete envWithoutFormatter.VOWEN_OXFMT
  const explicit = spawnSync(
    process.execPath,
    ['--import', preload, script, '17', '2'],
    { env: envWithoutFormatter, encoding: 'utf8' },
  )
  assert.equal(explicit.status, 0, explicit.stderr)
  const explicitSummary = JSON.parse(explicit.stdout)
  assert.equal(explicitSummary.length, contracts.length)
  assert.ok(explicitSummary.every(entry => entry.cases === 2))

  const fixtures = JSON.parse(
    readFileSync(path.join(outRoot, 'packages/check/quality/fixtures.json'), 'utf8'),
  )
  assert.equal(fixtures.length, contracts.length)
  assert.ok(fixtures.every(entry => entry.cases === 2))
  assert.equal(
    readdirSync(path.join(outRoot, 'test/generated')).length,
    contracts.length,
  )

  const passthroughFormatter = path.join(tmp, 'oxfmt-passthrough.sh')
  writeFileSync(passthroughFormatter, '#!/bin/sh\ncat\n', { mode: 0o755 })
  const defaults = spawnSync(process.execPath, ['--import', preload, script], {
    env: { ...process.env, VOWEN_OXFMT: passthroughFormatter },
    encoding: 'utf8',
  })
  assert.equal(defaults.status, 0, defaults.stderr)
  const defaultSummary = JSON.parse(defaults.stdout)
  assert.equal(defaultSummary.length, contracts.length)
  assert.ok(defaultSummary.every(entry => entry.cases === 64))
})
