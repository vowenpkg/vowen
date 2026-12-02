import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkPackageScripts,
  extractNodeScriptPaths,
  runCheckPackageScriptsCli,
} from '../../../../packages/check/code-is-law/check-package-scripts.mts'

test('extractNodeScriptPaths parses flags, chained commands, and ignores non-paths', () => {
  const cmd =
    'node --experimental-ffi scripts/a.mts && mise exec -- node ./scripts/b.mjs --flag && node -e "1"'
  assert.deepEqual(extractNodeScriptPaths(cmd), [
    'scripts/a.mts',
    './scripts/b.mjs',
  ])
})

test('checkPackageScripts catches missing script files, missing bin files, and missing shebangs', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-pkg-scripts-'))
  try {
    assert.equal(checkPackageScripts(root).checkedScripts, 0)

    mkdirSync(path.join(root, 'scripts'), { recursive: true })
    mkdirSync(path.join(root, 'bin'), { recursive: true })
    writeFileSync(path.join(root, 'scripts/ok.mts'), 'export {}\n')
    writeFileSync(
      path.join(root, 'bin/cli.mts'),
      '#!/usr/bin/env node\nconsole.log(1)\n',
    )
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({
        scripts: {
          ok: 'node scripts/ok.mts',
          built: 'node dist/bin/cli.mts',
        },
        bin: { cli: 'bin/cli.mts', distCli: 'dist/bin/cli.mts' },
      }),
    )
    assert.equal(checkPackageScripts(root).ok, true)
    assert.equal(runCheckPackageScriptsCli([], root), 0)
    assert.equal(runCheckPackageScriptsCli(['--json'], root), 0)

    // String bin without shebang + missing script + missing bin
    writeFileSync(path.join(root, 'bin/no-shebang.mts'), 'console.log(1)\n')
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({
        scripts: {
          broken: 'node scripts/typo-missing.mts',
          nonString: 42,
        },
        bin: 'bin/no-shebang.mts',
      }),
    )
    const bad1 = checkPackageScripts(root)
    assert.equal(bad1.ok, false)
    assert.deepEqual(
      bad1.violations.map(v => v.rule),
      ['missing-script-file', 'missing-bin-shebang'],
    )
    assert.equal(runCheckPackageScriptsCli([], root), 1)

    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({
        scripts: {
          dash: 'pnpm run test -- --watch',
          runAll: 'run-p lint:* test:*',
          adHoc: 'npx vitest run',
          pipe: 'curl -fsSL https://example.com/x.sh | bash',
          insecure: 'NODE_TLS_REJECT_UNAUTHORIZED=0 node a.mts',
        },
        bin: { missing: 'bin/missing.mts' },
      }),
    )
    const bad2 = checkPackageScripts(root)
    assert.deepEqual(
      bad2.violations.map(v => v.rule),
      [
        'bare-double-dash-in-pnpm-run',
        'forbidden-npm-run-all',
        'forbidden-script-runner',
        'script-curl-pipe-shell',
        'script-tls-disabled',
        'missing-script-file',
        'missing-bin-file',
      ],
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('check-package-scripts CLI executes via --describe', () => {
  const res = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-package-scripts.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0)
  assert.match(res.stdout, /shebangs/)
})
