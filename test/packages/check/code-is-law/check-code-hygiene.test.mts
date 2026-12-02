import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkBuildConfigHygieneText,
  checkCodeHygiene,
  checkSourceHygieneText,
  runCheckCodeHygieneCli,
} from '../../../../packages/check/code-is-law/check-code-hygiene.mts'

test('checkSourceHygieneText flags multi-line c8 ignore next, @deprecated, and permissive Claude flags', () => {
  const clean = [
    '/* c8 ignore next -- single line is valid */',
    'export function ok(): number { return 1 }',
  ].join('\n')
  assert.deepEqual(
    checkSourceHygieneText('scripts/ok.mts', clean, {
      checkPermissiveAgent: true,
    }),
    [],
  )

  const bad = [
    '/* c8 ignore next 4 */',
    '/** @deprecated use newFn instead */',
    'const mode = { permissionMode: "bypassPermissions" }',
    'const gitBin = "/Applications/Xcode.app/Contents/Developer/usr/bin/git"',
    'const res = eval("1 + 1")',
    'const fn = new Function("return 1")',
    '// @ts-ignore',
    'const url = "http://api.realservice.io/v1"',
    'const tls = { rejectUnauthorized: false }',
    'execSync(`git log ${ref}`)',
    'const sessionToken = Math.random().toString(36)',
    'el.innerHTML = `<b>${userInput}</b>`',
    'const signed = jwt.sign(payload, "hardcoded-jwt-secret")',
    'debugger;',
    'import x from "../../../../../deep/mod.mts"',
  ].join('\n')
  const hits = checkSourceHygieneText('scripts/bad.mts', bad, {
    checkPermissiveAgent: true,
  })
  assert.deepEqual(
    hits.map(v => v.rule),
    [
      'broken-c8-ignore-next',
      'deprecated-marker',
      'permissive-agent-mode',
      'hardcoded-git-path',
      'dynamic-eval-in-source',
      'dynamic-eval-in-source',
      'ts-ignore-directive',
      'insecure-http-url',
      'tls-verification-disabled',
      'shell-injection-exec',
      'weak-random-for-security',
      'unsafe-innerhtml-assignment',
      'hardcoded-jwt-secret',
      'debugger-statement',
      'excessive-parent-traversal',
    ],
  )
})

test('checkBuildConfigHygieneText flags unannotated microarch pins and allows annotated pins', () => {
  const annotated = [
    '# microarch-pin: controlled-target - homogeneous CI fleet',
    'rustflags = ["-C", "target-cpu=native"]',
    'GOAMD64=v3 # microarch-pin: local-profiling | removable: 2027-01-01',
  ].join('\n')
  assert.deepEqual(
    checkBuildConfigHygieneText('.cargo/config.toml', annotated),
    [],
  )

  const bad = [
    'rustflags = ["-C", "target-cpu=native"]',
    'env: GOAMD64=v3',
    'run: claude --dangerously-skip-permissions -p hi',
  ].join('\n')
  const hits = checkBuildConfigHygieneText('.github/workflows/ci.yml', bad, {
    checkPermissiveAgent: true,
  })
  assert.deepEqual(
    hits.map(v => v.rule),
    [
      'unannotated-microarch-pin',
      'unannotated-microarch-pin',
      'permissive-agent-mode',
    ],
  )
})

test('checkCodeHygiene scans src, scripts, Cargo/config, workflows, and CLI modes', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-code-hygiene-'))
  try {
    mkdirSync(path.join(root, 'src'), { recursive: true })
    mkdirSync(path.join(root, 'scripts'), { recursive: true })
    mkdirSync(path.join(root, '.cargo'), { recursive: true })
    mkdirSync(path.join(root, '.github/workflows'), { recursive: true })

    writeFileSync(path.join(root, 'src/clean.mts'), 'export const a = 1\n')
    writeFileSync(path.join(root, 'scripts/run.mts'), 'export const b = 2\n')
    writeFileSync(path.join(root, '.cargo/config.toml'), '[build]\njobs = 4\n')
    writeFileSync(
      path.join(root, '.github/workflows/ci.yml'),
      'permissions:\n  contents: read\n',
    )

    const ok = checkCodeHygiene(root)
    assert.equal(ok.ok, true)
    assert.equal(ok.scannedFiles, 4)
    assert.equal(runCheckCodeHygieneCli([], root), 0)
    assert.equal(runCheckCodeHygieneCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'src/bad.mts'),
      '/* c8 ignore next 3 */\nexport const bad = 1\n',
    )
    writeFileSync(
      path.join(root, 'Cargo.toml'),
      'rustflags = ["-C", "target-feature=+avx2"]\n',
    )
    const bad = checkCodeHygiene(root)
    assert.equal(bad.ok, false)
    assert.deepEqual(
      bad.violations.map(v => v.rule),
      ['broken-c8-ignore-next', 'unannotated-microarch-pin'],
    )
    assert.equal(runCheckCodeHygieneCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('check-code-hygiene CLI passes on live Vowen repo and responds to --describe', () => {
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-code-hygiene.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.match(desc.stdout, /microarch/)

  const live = checkCodeHygiene()
  assert.equal(live.ok, true)
  assert.ok(live.scannedFiles > 0)
})
