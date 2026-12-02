import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { refreshChartReferences } from '../../../../.vowen/scripts/gen/chart-references.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-chart-refs-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function sha12(bytes: string): string {
  return crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 12)
}

test('refreshChartReferences hashes assets/bench SVGs and leaves non-bench or missing SVGs untouched', t => {
  const root = makeTempDir(t)
  mkdirSync(path.join(root, 'assets', 'bench'), { recursive: true })
  mkdirSync(path.join(root, 'assets', 'other'), { recursive: true })
  mkdirSync(path.join(root, 'docs'), { recursive: true })

  const chartSvg = '<svg>chart-v1</svg>\n'
  const chartPath = path.join(root, 'assets', 'bench', 'perf.svg')
  writeFileSync(chartPath, chartSvg)
  writeFileSync(
    path.join(root, 'assets', 'other', 'logo.svg'),
    '<svg>logo</svg>',
  )

  const expectedHash = sha12(chartSvg)
  const readmePath = path.join(root, 'README.md')
  const benchmarksPath = path.join(root, 'docs', 'benchmarks.md')

  writeFileSync(
    readmePath,
    [
      '![perf](assets/bench/perf.svg)',
      '![stale](assets/bench/perf.svg?v=000000000000)',
      '![missing](assets/bench/missing.svg?v=123)',
      '![outside](assets/other/logo.svg)',
    ].join('\n'),
  )
  writeFileSync(
    benchmarksPath,
    '![perf](../assets/bench/perf.svg?v=old)\n![outside](../assets/other/logo.svg)\n',
  )

  refreshChartReferences({ root })

  assert.equal(
    readFileSync(readmePath, 'utf8'),
    [
      `![perf](assets/bench/perf.svg?v=${expectedHash})`,
      `![stale](assets/bench/perf.svg?v=${expectedHash})`,
      '![missing](assets/bench/missing.svg?v=123)',
      '![outside](assets/other/logo.svg)',
    ].join('\n'),
  )
  assert.equal(
    readFileSync(benchmarksPath, 'utf8'),
    `![perf](../assets/bench/perf.svg?v=${expectedHash})\n![outside](../assets/other/logo.svg)\n`,
  )

  // Re-running when already current skips writing.
  const writeSpy = t.mock.method(
    { writeFileSync },
    'writeFileSync',
    () => undefined,
  )
  refreshChartReferences({ root })
  assert.equal(writeSpy.mock.callCount(), 0)
})

test('refreshChartReferences defaults root to REPO_ROOT', t => {
  const root = makeTempDir(t)
  mkdirSync(path.join(root, 'assets', 'bench'), { recursive: true })
  mkdirSync(path.join(root, 'docs'), { recursive: true })
  const svg = '<svg>default-root</svg>'
  writeFileSync(path.join(root, 'assets', 'bench', 'c.svg'), svg)
  writeFileSync(path.join(root, 'README.md'), '![c](assets/bench/c.svg)\n')
  writeFileSync(path.join(root, 'docs', 'benchmarks.md'), 'no charts\n')

  const preload = path.join(root, 'preload.mjs')
  const pathsMock = path.join(root, 'paths-mock.mjs')
  const modulePath = fileURLToPath(
    new URL(
      '../../../../.vowen/scripts/gen/chart-references.mts',
      import.meta.url,
    ),
  )
  writeFileSync(pathsMock, `export const REPO_ROOT = ${JSON.stringify(root)}\n`)
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/gen/chart-references.mts') && specifier === '../paths.mts') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})\n`,
  )

  const res = spawnSync(
    process.execPath,
    [
      '--import',
      preload,
      '--input-type=module',
      '-e',
      `import { refreshChartReferences } from ${JSON.stringify(pathToFileURL(modulePath).href)}; refreshChartReferences()`,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0, res.stderr)
  assert.equal(
    readFileSync(path.join(root, 'README.md'), 'utf8'),
    `![c](assets/bench/c.svg?v=${sha12(svg)})\n`,
  )
})
