import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply, plan } from '../../../../../src/vowen/plan.mts'

const require = createRequire(import.meta.url)

test('Windows path utility inlines without dependencies and records its source hash', () => {
  const directory = mkdtempSync(join(tmpdir(), 'vowen-windows-path-'))
  try {
    const proposal = plan(directory, ['utility/paths/windows'])
    assert.deepEqual(proposal.snippets, ['utility/paths/windows'])
    assert.ok(
      proposal.changes.some(
        change => change.file === '.vowen/scripts/lib/paths/windows.mts',
      ),
    )
    apply(proposal)
    const installed = require(
      join(directory, '.vowen/scripts/lib/paths/windows.mts'),
    )
    assert.deepEqual(installed.splitWindowsPath('C:\\folder\\file'), {
      root: 'C:\\',
      parts: ['folder', 'file'],
    })
    const lock = JSON.parse(
      readFileSync(join(directory, '.vowen/snippets.lock.json'), 'utf8'),
    )
    assert.match(
      lock.sources['utility/paths/windows'][
        'packages/pasta/src/paths/windows.mts'
      ],
      /^[a-f0-9]{64}$/,
    )
    assert.ok(
      plan(directory).changes.every(change => change.status === 'unchanged'),
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
