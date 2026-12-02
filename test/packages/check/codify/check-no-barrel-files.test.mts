import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  checkBarrelFileText,
  checkNoBarrelFiles,
  isPureBarrelSource,
  runCheckNoBarrelFilesCli,
} from '../../../../packages/check/codify/check-no-barrel-files.mts'

function withTempRepo(fn: (root: string) => void): void {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-no-barrel-'))
  try {
    fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('isPureBarrelSource detects pure re-export barrels and allows real modules', () => {
  assert.equal(isPureBarrelSource("export * from './leaf.mts'\n"), true)
  assert.equal(isPureBarrelSource("export * as ns from './leaf.mts'\n"), true)
  assert.equal(
    isPureBarrelSource(
      "/* comment */\nexport { a, b as c } from './a.mts'\nexport type { T } from './b.mts'\n",
    ),
    true,
  )
  assert.equal(
    isPureBarrelSource(
      "'use strict'\nexport {\n  alpha,\n  beta,\n} from './leaf.mts'\n",
    ),
    true,
  )
  assert.equal(
    isPureBarrelSource(
      "#!/usr/bin/env node\n// header\n'use strict';\nexport /* c */ { a } from './a.mts'\n",
    ),
    true,
  )
  assert.equal(isPureBarrelSource("export type { T } from './b.mts'\n"), true)
  assert.equal(isPureBarrelSource("\uFEFFexport * from './bom.mts'\n"), true)

  assert.equal(isPureBarrelSource(''), false)
  assert.equal(isPureBarrelSource('#!/usr/bin/env node export from'), false)
  assert.equal(isPureBarrelSource('// comment only\n'), false)
  assert.equal(isPureBarrelSource('// export from'), false)
  assert.equal(isPureBarrelSource('export const value = 1\n'), false)
  assert.equal(isPureBarrelSource("exportFoo(); // from './a.mts'\n"), false)
  assert.equal(
    isPureBarrelSource("export type Foo = { x: 1 }\n// from './a.mts'\n"),
    false,
  )
  assert.equal(
    isPureBarrelSource("'unterminated\nexport { a } from './a.mts'\n"),
    false,
  )
  assert.equal(
    isPureBarrelSource(
      "export { a } from './a.mts'\nexport const own = true\n",
    ),
    false,
  )
  assert.equal(
    isPureBarrelSource("import { a } from './a.mts'\nexport const b = a\n"),
    false,
  )
})

test('checkBarrelFileText allows package entrypoints and flags internal barrels', () => {
  const entrypoints = new Set(['packages/demo/sub/entry.mts'])
  assert.deepEqual(
    checkBarrelFileText(
      'packages/demo/sub/entry.mts',
      "export * from './impl.mts'\n",
      entrypoints,
    ),
    [],
  )
  assert.deepEqual(
    checkBarrelFileText(
      'packages/demo/index.mts',
      "export * from './impl.mts'\n",
    ),
    [],
  )
  assert.deepEqual(
    checkBarrelFileText(
      'scripts/types/foo.d.mts',
      "export type { Foo } from './bar.mts'\n",
    ),
    [],
  )

  const hits = checkBarrelFileText(
    'scripts/quality/image/optim/index.mts',
    "// barrel\nexport { run } from './run.mts'\n",
  )
  assert.equal(hits.length, 1)
  assert.equal(hits[0]!.rule, 'no-barrel-file')
  assert.equal(hits[0]!.line, 2)
})

test('checkNoBarrelFiles scans a repo, honors package.json exports, and reports internal barrels', () => {
  withTempRepo(root => {
    mkdirSync(path.join(root, 'packages/demo/src'), { recursive: true })
    mkdirSync(path.join(root, 'scripts/quality/image'), { recursive: true })
    writeFileSync(
      path.join(root, 'packages/demo/package.json'),
      JSON.stringify({
        name: '@demo/pkg',
        exports: {
          '.': './src/index.mts',
          './sub': './src/sub-entry.mts',
        },
      }),
    )
    writeFileSync(
      path.join(root, 'packages/demo/src/index.mts'),
      "export * from './core.mts'\n",
    )
    writeFileSync(
      path.join(root, 'packages/demo/src/sub-entry.mts'),
      "export { run } from './core.mts'\n",
    )
    writeFileSync(
      path.join(root, 'packages/demo/src/core.mts'),
      'export function run() { return 1 }\n',
    )
    writeFileSync(
      path.join(root, 'scripts/quality/image/run.mts'),
      'export const ok = true\n',
    )

    const clean = checkNoBarrelFiles(root)
    assert.equal(clean.ok, true)
    assert.equal(clean.violations.length, 0)
    assert.equal(runCheckNoBarrelFilesCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'scripts/quality/image/index.mts'),
      "export { ok } from './run.mts'\n",
    )
    const failing = checkNoBarrelFiles(root)
    assert.equal(failing.ok, false)
    assert.equal(failing.violations.length, 1)
    assert.equal(failing.violations[0]!.file, 'scripts/quality/image/index.mts')
    assert.equal(runCheckNoBarrelFilesCli([], root), 1)
  })
})

test('check-no-barrel-files CLI passes on the current repository and supports --describe', () => {
  const describeResult = spawnSync(
    process.execPath,
    ['packages/check/codify/check-no-barrel-files.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(describeResult.stdout, /barrel/iu)

  const checkResult = spawnSync(
    process.execPath,
    ['packages/check/codify/check-no-barrel-files.mts', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(checkResult.status, 0, checkResult.stderr)
  const parsed = JSON.parse(checkResult.stdout) as {
    ok: boolean
    scannedFiles: number
    violations: unknown[]
  }
  assert.equal(parsed.ok, true)
  assert.ok(parsed.scannedFiles > 100)
  assert.deepEqual(parsed.violations, [])
})
