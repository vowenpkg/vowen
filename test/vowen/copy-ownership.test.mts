import test from 'node:test'
import assert from 'node:assert/strict'
import {
  cpSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { plan, apply } from '../../src/vowen/plan.mjs'

test('copied utilities run after relocation without copy metadata or shared state', t => {
  const workspace = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-owned-copy-')),
  )
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  apply(plan(workspace, ['utility/arrays/unique']))
  const relocated = path.join(workspace, 'independent')
  cpSync(path.join(workspace, 'scripts/vowen'), relocated, { recursive: true })
  rmSync(path.join(workspace, 'scripts'), { recursive: true })
  rmSync(path.join(workspace, '.vowen'), { recursive: true })
  writeFileSync(
    path.join(relocated, 'consumer.mjs'),
    "import { arrayUnique } from './lib/arrays/unique.mjs'\n" +
      'process.stdout.write(JSON.stringify(arrayUnique([3, 3, 1, 2, 1])))\n',
  )
  const result = spawnSync(
    process.execPath,
    ['--permission', '--allow-fs-read=' + relocated, 'consumer.mjs'],
    {
      cwd: relocated,
      env: {
        HOME: relocated,
        VOWEN_HOME: path.join(relocated, 'absent-state'),
      },
      encoding: 'utf8',
    },
  )
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), [3, 1, 2])
})
