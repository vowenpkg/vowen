import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { dogfood, lintAuthored } from '../../../scripts/quality/dogfood.mts'

function fixture(t: TestContext) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-dogfood-test-'))
  mkdirSync(path.join(root, 'catalog/settings'), { recursive: true })
  for (const name of ['oxlintrc.json', 'oxfmtrc.json']) {
    const content = JSON.stringify({ fixture: name })
    writeFileSync(path.join(root, `.${name}`), content)
    writeFileSync(path.join(root, 'catalog/settings', name), content)
  }
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

const executable = '/usr/bin/true'

test('quality lint checks generated config parity and supports fix mode', t => {
  const root = fixture(t)
  lintAuthored({ root, oxlint: executable, oxfmt: executable })
  lintAuthored({ root, oxlint: executable, oxfmt: executable, fix: true })
  writeFileSync(path.join(root, '.oxlintrc.json'), '{}')
  assert.throws(
    () => lintAuthored({ root, oxlint: executable, oxfmt: executable }),
    /settings drifted/,
  )
})

test('quality fix mode formats authored files before fixing lint', t => {
  const root = fixture(t)
  const calls = path.join(root, 'calls')
  const formatter = path.join(root, 'formatter')
  const linter = path.join(root, 'linter')
  for (const executable of [formatter, linter]) {
    writeFileSync(
      executable,
      `#!/bin/sh\nprintf '%s\\n' "$0 $*" >> ${JSON.stringify(calls)}\n`,
      { mode: 0o755 },
    )
  }
  lintAuthored({ root, oxfmt: formatter, oxlint: linter, fix: true })
  const invocations = readFileSync(calls, 'utf8').trim().split('\n')
  assert.match(invocations[0]!, /formatter --config \.oxfmtrc\.json/u)
  assert.doesNotMatch(invocations[0]!, /--check/u)
  assert.match(invocations[1]!, /linter --config \.oxlintrc\.json/u)
  assert.match(invocations[1]!, /--fix/u)
})

test('quality dogfood creates, validates, and removes a generated consumer project', t => {
  const root = fixture(t)
  assert.doesNotThrow(() =>
    dogfood({ root, oxlint: executable, oxfmt: executable }),
  )
})

test(
  'quality command runs the full dogfood flow by default',
  {
    skip: process.env.VOWEN_NATIVE_OBSERVER_DIR
      ? 'Covered in the native pass; the inspector preload makes this integration exceed its subprocess timeout.'
      : false,
  },
  () => {
    const root = fileURLToPath(new URL('../../../', import.meta.url))
    const script = fileURLToPath(
      new URL('../../../scripts/quality/dogfood.mts', import.meta.url),
    )
    const result = spawnSync(process.execPath, [script], {
      cwd: root,
      encoding: 'utf8',
      timeout: 60_000,
      env: {
        ...process.env,
        VOWEN_OXLINT: executable,
        VOWEN_OXFMT: executable,
      },
    })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, /"status":"pass"/u)
  },
)

test('quality dogfood removes its temporary consumer when generated lint fails', t => {
  const root = fixture(t)
  const oxlint = path.join(root, 'oxlint')
  const oxfmt = path.join(root, 'oxfmt')
  const counter = path.join(root, 'lint-count')
  writeFileSync(
    oxlint,
    `#!/bin/sh
count=0
if [ -f ${JSON.stringify(counter)} ]; then count=$(cat ${JSON.stringify(counter)}); fi
count=$((count + 1))
echo "$count" > ${JSON.stringify(counter)}
[ "$count" -lt 2 ]
`,
    { mode: 0o755 },
  )
  writeFileSync(oxfmt, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const before = new Set(
    readdirSync(os.tmpdir()).filter(name => name.startsWith('vowen-dogfood-')),
  )
  assert.throws(() => dogfood({ root, oxlint, oxfmt }), /failed|exited|status/i)
  const after = readdirSync(os.tmpdir()).filter(name =>
    name.startsWith('vowen-dogfood-'),
  )
  assert.deepEqual(
    after.filter(name => !before.has(name)),
    [],
  )
})

test('quality CLI runs authored lint checks without generating a consumer', t => {
  const root = fixture(t)
  const lint = path.join(root, 'lint')
  const format = path.join(root, 'format')
  const calls = path.join(root, 'calls')
  for (const executable of [lint, format]) {
    writeFileSync(
      executable,
      `#!/bin/sh\nprintf '%s\\n' "$0 $*" >> ${JSON.stringify(calls)}\nexit 0\n`,
      { mode: 0o755 },
    )
  }
  const script = path.resolve('scripts/quality/dogfood.mts')
  const before = new Set(
    readdirSync(os.tmpdir()).filter(name => name.startsWith('vowen-dogfood-')),
  )
  const result = spawnSync(process.execPath, [script, '--lint-only'], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      VOWEN_OXLINT: lint,
      VOWEN_OXFMT: format,
    },
  })
  assert.equal(result.status, 0, result.stderr)
  const invocations = readFileSync(calls, 'utf8')
  assert.match(invocations, /format .*--check/u)
  assert.match(invocations, /lint .*--deny-warnings/u)
  assert.deepEqual(
    readdirSync(os.tmpdir()).filter(
      name => name.startsWith('vowen-dogfood-') && !before.has(name),
    ),
    [],
  )
})
