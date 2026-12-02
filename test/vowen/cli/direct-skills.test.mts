import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import { main } from '../../../src/vowen/cli.mts'
import {
  resolveDirectSkillCommand,
  runDirectSkill,
} from '../../../src/vowen/direct-skills.mts'

function makeTempGitRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-direct-skills-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const init = spawnSync('git', ['init', '--quiet', dir], { encoding: 'utf8' })
  assert.equal(init.status, 0, init.stderr)
  return dir
}

test('resolveDirectSkillCommand maps tidy, spend, map, and audit gha to backing scripts', t => {
  const root = makeTempGitRepo(t)
  const tidyCmd = resolveDirectSkillCommand(
    { fix: true, json: true, repo: 'vowen', task: 'tidy' },
    root,
  )
  assert.match(tidyCmd.script, /tidy-files\.mts$/)
  assert.deepEqual(tidyCmd.args, ['--fix', '--repo', 'vowen', '--json'])
  assert.equal(tidyCmd.cwd, root)

  const tidyDefault = resolveDirectSkillCommand(
    { fix: false, json: false, task: 'tidy' },
    root,
  )
  assert.deepEqual(tidyDefault.args, [])

  const spendUsage = resolveDirectSkillCommand(
    { action: 'usage', harness: 'codex', json: true, task: 'spend' },
    root,
  )
  assert.match(spendUsage.script, /\.vowen\/scripts\/spend\/usage\.mts$/)
  assert.deepEqual(spendUsage.args, ['--harness', 'codex', '--json'])

  const spendReport = resolveDirectSkillCommand(
    { action: 'report', json: false, task: 'spend' },
    root,
  )
  assert.match(spendReport.script, /\.vowen\/scripts\/spend\/report\.mts$/)
  assert.deepEqual(spendReport.args, [])

  const spendForecast = resolveDirectSkillCommand(
    { action: 'forecast', json: false, task: 'spend' },
    root,
  )
  assert.match(spendForecast.script, /\.vowen\/scripts\/spend\/forecast\.mts$/)

  const mapCmd = resolveDirectSkillCommand(
    { json: true, targets: ['src/vowen/cli.mts'], task: 'map' },
    root,
  )
  assert.match(mapCmd.script, /\.vowen\/scripts\/gen\/repo-map\.mts$/)
  assert.deepEqual(mapCmd.args, ['src/vowen/cli.mts', '--json'])

  const mapNoJson = resolveDirectSkillCommand(
    { json: false, targets: ['src/vowen/cli.mts'], task: 'map' },
    root,
  )
  assert.deepEqual(mapNoJson.args, ['src/vowen/cli.mts'])

  const auditCmd = resolveDirectSkillCommand(
    {
      conform: true,
      json: true,
      kind: 'gha',
      targets: ['example-org/vowen'],
      task: 'audit',
      vowen: true,
    },
    root,
  )
  assert.match(auditCmd.script, /auditing-gha\/run\.mts$/)
  assert.deepEqual(auditCmd.args, [
    '--vowen',
    '--conform',
    '--json',
    'example-org/vowen',
  ])

  const auditMinimal = resolveDirectSkillCommand(
    {
      conform: false,
      json: false,
      kind: 'gha',
      targets: [],
      task: 'audit',
      vowen: false,
    },
    root,
  )
  assert.deepEqual(auditMinimal.args, [])

  // Throws cleanly when neither root nor sourceRoot holds the backing script.
  const emptySource = mkdtempSync(path.join(os.tmpdir(), 'vowen-empty-src-'))
  t.after(() => rmSync(emptySource, { force: true, recursive: true }))
  assert.throws(
    () =>
      resolveDirectSkillCommand(
        { fix: false, json: false, task: 'tidy' },
        root,
        emptySource,
      ),
    /Direct skill script not found for tidy/,
  )
})

test('runDirectSkill executes backing script, propagates non-zero status, and throws on spawn error', t => {
  const root = makeTempGitRepo(t)
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  const calls: Array<{
    args: readonly string[]
    command: string
    cwd: string
  }> = []
  runDirectSkill(
    { json: false, targets: ['src/vowen/path.mts'], task: 'map' },
    root,
    (command, args, opts) => {
      calls.push({ args, command, cwd: opts.cwd })
      return { status: 0 }
    },
  )
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.command, process.execPath)
  assert.match(calls[0]!.args[0]!, /repo-map\.mts$/)
  assert.equal(calls[0]!.args[1], 'src/vowen/path.mts')

  process.exitCode = undefined
  runDirectSkill({ fix: false, json: false, task: 'tidy' }, root, () => ({
    status: 2,
  }))
  assert.equal(process.exitCode, 2)

  process.exitCode = undefined
  runDirectSkill({ fix: false, json: false, task: 'tidy' }, root, () => ({
    signal: 'SIGTERM',
    status: null,
  }))
  assert.equal(process.exitCode, 1)

  assert.throws(
    () =>
      runDirectSkill({ fix: false, json: false, task: 'tidy' }, root, () => ({
        error: new Error('ENOENT'),
        status: null,
      })),
    /Direct skill tidy failed: ENOENT/,
  )
})

test('CLI main dispatches zero-LLM direct skill subcommands (map, tidy, spend, audit gha)', async t => {
  const root = makeTempGitRepo(t)
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })
  // Place stub scripts inside the temp repo root so main() resolves them locally.
  const stubPaths = [
    '.claude/skills/vowen/tidying-files/lib/tidy-files.mts',
    '.vowen/scripts/spend/usage.mts',
    '.vowen/scripts/gen/repo-map.mts',
    '.claude/skills/vowen/auditing-gha/run.mts',
  ]
  for (const rel of stubPaths) {
    const abs = path.join(root, rel)
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, 'process.exit(0)\n')
  }

  process.exitCode = undefined
  await main(['tidy', '--root', root])
  assert.equal(process.exitCode, undefined)

  await main(['spend', '--root', root, '--harness', 'claude', '--json'])
  assert.equal(process.exitCode, undefined)

  await main(['map', '--root', root, 'src/a.mts'])
  assert.equal(process.exitCode, undefined)

  await main(['audit', 'gha', '--root', root, '--vowen'])
  assert.equal(process.exitCode, undefined)
})
