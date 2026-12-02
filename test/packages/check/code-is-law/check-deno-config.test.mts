import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkDenoConfig,
  checkDenoConfigText,
  runCheckDenoConfigCli,
} from '../../../../packages/check/code-is-law/check-deno-config.mts'

test('checkDenoConfigText catches invalid JSONC, lock: false, unsafe task flags, http:// imports, and unpinned registry imports', () => {
  assert.deepEqual(
    checkDenoConfigText(
      'deno.jsonc',
      `{
        // clean deno config
        "lock": true,
        "tasks": {
          "test": "deno test --allow-read",
          "build": { "command": "deno compile --allow-read" },
          "noop": 123,
        },
        "imports": {
          "std/": "jsr:@std/assert@1.0.0",
          "local": "http://localhost:8000/mod.ts",
          "ignored": 42,
        },
      }`,
    ),
    [],
  )
  assert.deepEqual(
    checkDenoConfigText('deno.json', '{bad').map(v => v.rule),
    ['invalid-deno-config'],
  )
  assert.deepEqual(
    checkDenoConfigText('deno.json', '[]').map(v => v.rule),
    ['invalid-deno-config'],
  )
  assert.deepEqual(
    checkDenoConfigText(
      'deno.json',
      JSON.stringify({
        lock: false,
        tasks: {
          unsafe: 'deno run -A main.ts',
          tls: { command: 'deno run --unsafely-ignore-certificate-errors a.ts' },
        },
        imports: {
          plain: 'http://cdn.example.com/lib.ts',
          unpinned: 'npm:lodash',
        },
      }),
    ).map(v => v.rule),
    [
      'deno-lockfile-disabled',
      'deno-unsafe-task-flag',
      'deno-unsafe-task-flag',
      'deno-plaintext-http-import',
      'deno-unpinned-registry-import',
    ],
  )
})

test('checkDenoConfig scans deno.json/jsonc and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-deno-'))
  try {
    assert.equal(checkDenoConfig(root).checkedFiles, 0)
    writeFileSync(
      path.join(root, 'deno.json'),
      JSON.stringify({ lock: true }),
    )
    assert.equal(runCheckDenoConfigCli([], root), 0)
    assert.equal(runCheckDenoConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'deno.json'),
      JSON.stringify({ lock: false }),
    )
    assert.equal(runCheckDenoConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkDenoConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-deno-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
