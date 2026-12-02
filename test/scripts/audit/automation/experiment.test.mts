import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  main,
  runExperiment,
} from '../../../../scripts/audit/automation/experiment.mts'

test('experiment validates required inputs and positive runs', async () => {
  await assert.rejects(runExperiment({}), /Use --baseline/)
  await assert.rejects(
    runExperiment({
      baseline: 'b',
      candidate: 'c',
      model: 'm',
      patch: 'p',
      upstream: 'u',
      runs: 0,
    }),
    /Use --baseline/,
  )
})

test('experiment runs alternating executables, forwards args, hashes inputs, and reports runner metadata', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-exp-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const files = Object.fromEntries(
    ['base', 'cand', 'patch'].map(name => {
      const file = path.join(dir, name)
      writeFileSync(file, name)
      return [name, file]
    }),
  )
  const calls: unknown[][] = []
  let tick = 0
  const report = await runExperiment(
    {
      baseline: files.base,
      candidate: files.cand,
      patch: files.patch,
      model: 'model-x',
      upstream: 'deadbeef',
      runs: 2,
      args: ['--help', 'a b'],
    },
    {
      execFileSync: (...args: unknown[]) => {
        calls.push(args)
        return ''
      },
      now: () => tick++ * 2,
      platform: () => 'fixture-os',
      arch: () => 'fixture-arch',
      cpus: () => [{ model: 'fixture-cpu' }],
    },
  )
  assert.deepEqual(
    calls.map(call => call[0]),
    [files.base, files.cand, files.cand, files.base],
  )
  assert.deepEqual(calls[0][1], ['--help', 'a b'])
  assert.deepEqual(
    report.samples.map(sample => sample.kind),
    ['baseline', 'candidate', 'candidate', 'baseline'],
  )
  assert.equal(
    report.patch,
    createHash('sha256').update(readFileSync(files.patch)).digest('hex'),
  )
  assert.deepEqual(report.runner, {
    platform: 'fixture-os',
    arch: 'fixture-arch',
    cpu: 'fixture-cpu',
  })
})

test('experiment renders a chart and closes the renderer even if screenshot fails', async () => {
  let closed = 0
  const priorDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const appended: unknown[] = []
  const element = () => ({
    style: { cssText: '' },
    textContent: '',
    append: (...children: unknown[]) => appended.push(...children),
  })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      body: {
        style: { cssText: '' },
        append: (...children: unknown[]) => appended.push(...children),
      },
      createElement: element,
    },
  })
  const restoreDocument = () => {
    if (priorDocument)
      Object.defineProperty(globalThis, 'document', priorDocument)
    else Reflect.deleteProperty(globalThis, 'document')
  }
  const common = {
    baseline: 'b',
    candidate: 'c',
    patch: 'p',
    model: 'm',
    upstream: 'u',
    runs: 1,
    chart: 'chart.png',
  }
  const renderer = {
    page: {
      goto: async () => {},
      setViewportSize: async () => {},
      evaluate: async (fn: (rows: unknown[]) => void, rows: unknown[]) =>
        fn(rows),
      screenshot: async () => {},
    },
    close: async () => {
      closed++
    },
  }
  try {
    await runExperiment(common, {
      execFileSync: () => '',
      digest: () => 'digest',
      now: () => 0,
      openRenderer: async () => renderer,
    })
    assert.equal(appended.length, 5)
  } finally {
    restoreDocument()
  }
  assert.equal(closed, 1)
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      body: { style: { cssText: '' }, append: () => {} },
      createElement: element,
    },
  })
  try {
    await assert.rejects(
      runExperiment(common, {
        execFileSync: () => '',
        digest: () => 'd',
        now: () => 0,
        openRenderer: async () => ({
          ...renderer,
          page: {
            ...renderer.page,
            screenshot: async () => {
              throw Error('shot')
            },
          },
        }),
      }),
      /shot/,
    )
  } finally {
    restoreDocument()
  }
  assert.equal(closed, 2)
})

test('experiment CLI entry parses options and logs its report through injected output', async () => {
  let output = ''
  const report = await main(
    [
      '--baseline',
      'b',
      '--candidate',
      'c',
      '--model',
      'm',
      '--patch',
      'p',
      '--upstream',
      'u',
      '--runs',
      '1',
      '--',
      'arg',
    ],
    {
      execFileSync: () => '',
      digest: () => 'sha',
      now: () => 1,
      log: (value: string) => {
        output = value
      },
    },
  )
  assert.deepEqual(report.args, ['arg'])
  assert.deepEqual(
    JSON.parse(output).samples.map((sample: { kind: string }) => sample.kind),
    ['baseline', 'candidate'],
  )
  const defaultClock = await main(
    [
      '--baseline',
      'b',
      '--candidate',
      'c',
      '--model',
      'm',
      '--patch',
      'p',
      '--upstream',
      'u',
      '--runs',
      '1',
    ],
    {
      execFileSync: () => '',
      digest: () => 'sha',
      log: () => {},
    },
  )
  assert.ok(
    defaultClock.samples.every(
      (sample: { ms: number }) => Number.isFinite(sample.ms) && sample.ms >= 0,
    ),
  )
})

test('experiment executable rejects malformed CLI options', () => {
  const script = fileURLToPath(
    new URL(
      '../../../../scripts/audit/automation/experiment.mts',
      import.meta.url,
    ),
  )
  const result = spawnSync(process.execPath, [script, '--unknown-option'], {
    encoding: 'utf8',
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Unknown option/)
})
