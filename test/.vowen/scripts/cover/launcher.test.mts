import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  resolveCoverageLauncher,
  resolvePnpmEntry,
} from '../../../../.vowen/scripts/cover/launcher.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cover-launcher-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return realpathSync(dir)
}

function restoreEnv(t: test.TestContext, key: string): void {
  const hadKey = key in process.env
  const prev = process.env[key]
  t.after(() => {
    if (hadKey) {
      process.env[key] = prev
    } else {
      delete process.env[key]
    }
  })
}

test('resolveCoverageLauncher routes run cover:types directly through Node', t => {
  const cwd = makeTempDir(t)
  const resolved = resolveCoverageLauncher(
    ['run', 'cover:types', '--strict', '--json'],
    cwd,
  )
  assert.deepEqual(resolved, {
    command: process.execPath,
    args: [
      path.join(cwd, '.vowen/scripts/cover/types/run.mts'),
      '--strict',
      '--json',
    ],
  })
})

test('resolveCoverageLauncher routes exec vitest directly to vitest.mjs under cwd', t => {
  const cwd = makeTempDir(t)
  writeFileSync(path.join(cwd, 'package.json'), '{"name":"fixture"}\n', 'utf8')
  const vitestDir = path.join(cwd, 'node_modules/vitest')
  mkdirSync(vitestDir, { recursive: true })
  writeFileSync(
    path.join(vitestDir, 'package.json'),
    '{"name":"vitest","version":"0.0.0"}\n',
    'utf8',
  )
  const vitestEntry = path.join(vitestDir, 'vitest.mjs')
  writeFileSync(vitestEntry, '// stub\n', 'utf8')

  const resolved = resolveCoverageLauncher(
    ['exec', 'vitest', 'run', '--coverage'],
    cwd,
  )
  assert.deepEqual(resolved, {
    command: process.execPath,
    args: [vitestEntry, 'run', '--coverage'],
  })
})

test('resolveCoverageLauncher delegates other commands to resolvePnpmCommand', t => {
  const cwd = makeTempDir(t)
  restoreEnv(t, 'npm_execpath')

  const pnpmEntry = path.join(cwd, 'pnpm.mjs')
  writeFileSync(pnpmEntry, '// stub\n', 'utf8')
  process.env['npm_execpath'] = pnpmEntry

  assert.deepEqual(resolveCoverageLauncher(['run', 'lint', '--fix'], cwd), {
    command: process.execPath,
    args: [pnpmEntry, 'run', 'lint', '--fix'],
  })

  delete process.env['npm_execpath']
  assert.deepEqual(resolveCoverageLauncher(['exec', 'oxfmt'], cwd), {
    command: 'pnpm',
    args: ['exec', 'oxfmt'],
  })
})

test('resolvePnpmEntry is re-exported and handles existing, pnpm.cjs fallback, and missing entrypoints', t => {
  const dir = makeTempDir(t)
  const binDir = path.join(dir, 'bin')
  mkdirSync(binDir, { recursive: true })
  writeFileSync(path.join(dir, 'package.json'), '{"name":"pnpm"}\n', 'utf8')
  const mjsPath = path.join(binDir, 'pnpm.mjs')
  writeFileSync(mjsPath, '// stub\n', 'utf8')

  assert.equal(resolvePnpmEntry(mjsPath), mjsPath)
  assert.equal(resolvePnpmEntry(path.join(binDir, 'pnpm.cjs')), mjsPath)
  assert.throws(
    () => resolvePnpmEntry(path.join(binDir, 'missing.cjs')),
    /Package-manager entrypoint is unavailable/,
  )
})
