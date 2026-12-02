import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  CANONICAL_SPAWN_PATH,
  main,
  scanFileForSpawnForks,
  scanRepoForSpawnForks,
  scanSourceForSpawnForks,
} from '../../../../.vowen/scripts/check/ai-spawn-helpers-are-canonical.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/ai-spawn-helpers-are-canonical.mts',
    import.meta.url,
  ),
)

describe('ai-spawn-helpers-are-canonical', () => {
  it('flags duplicate buildArgs, spawnAiAgent, and hand-rolled CLI wrappers while allowing canonical re-exports', () => {
    const cleanReExport = `
      import { buildArgs, spawnAiAgent } from '../ai/spawn.mts'
      export { buildArgs, spawnAiAgent }
    `
    assert.deepEqual(
      scanSourceForSpawnForks(
        '.vowen/scripts/ai-lint-fix/runtime.mts',
        cleanReExport,
      ),
      [],
    )

    const cleanDelegatedWrapper = `
      import { buildArgs, spawnAiAgent } from '../../../../.vowen/scripts/ai/spawn.mts'
      export function buildMigrationAiArgs(opts) {
        return buildArgs('claude', opts)
      }
      export async function spawnMigrationAiAgent(opts) {
        return await spawnAiAgent(opts)
      }
    `
    assert.deepEqual(
      scanSourceForSpawnForks(
        'packages/ai/catalog/skills/vowen/shared/scripts/ai-runtime.mts',
        cleanDelegatedWrapper,
      ),
      [],
    )

    const duplicateDecl = [
      "import { spawn } from '../process/child-process.mts'",
      'export function buildArgs(agent, opts) { return [] }',
      'export const spawnAiAgent = async opts => spawn("claude", [])',
    ].join('\n')
    const dupHits = scanSourceForSpawnForks('scripts/fork.mts', duplicateDecl)
    assert.equal(dupHits.length, 2)
    assert.equal(dupHits[0]!.line, 2)
    assert.match(dupHits[0]!.detail, /duplicate `buildArgs` fork/)
    assert.equal(dupHits[1]!.line, 3)
    assert.match(dupHits[1]!.detail, /duplicate `spawnAiAgent` fork/)

    const handRolled = [
      "import { spawn } from '../process/child-process.mts'",
      "export function buildCustomAiArgs() { return ['--permission-mode', 'acceptEdits'] }",
      "export async function spawnCustomAiAgent() { return spawn('claude', []) }",
    ].join('\n')
    const rolledHits = scanSourceForSpawnForks('scripts/rolled.mts', handRolled)
    assert.equal(rolledHits.length, 2)
    assert.match(rolledHits[0]!.detail, /hand-rolls `buildCustomAiArgs`/)
    assert.match(rolledHits[1]!.detail, /hand-rolls `spawnCustomAiAgent`/)
  })

  it('scans a repo tree, ignores missing files and the canonical spawn module, and passes on the live repo', t => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-spawn-forks-'))
    t.after(() => rmSync(tmp, { force: true, recursive: true }))

    assert.deepEqual(scanFileForSpawnForks(tmp, 'scripts/missing.mts'), [])

    const canonicalAbs = path.join(tmp, CANONICAL_SPAWN_PATH)
    mkdirSync(path.dirname(canonicalAbs), { recursive: true })
    writeFileSync(
      canonicalAbs,
      'export function buildArgs() { return [] }\nexport async function spawnAiAgent() {}\n',
    )
    assert.deepEqual(scanRepoForSpawnForks(tmp), [])

    const forkAbs = path.join(tmp, 'scripts/bad-spawn.mts')
    mkdirSync(path.dirname(forkAbs), { recursive: true })
    writeFileSync(forkAbs, 'export function buildArgs() { return [] }\n')
    const hits = scanRepoForSpawnForks(tmp)
    assert.equal(hits.length, 1)
    assert.equal(hits[0]!.file, 'scripts/bad-spawn.mts')
    assert.equal(hits[0]!.line, 1)

    // Exercise main() in-process for both violation and clean paths.
    const prevExitCode = process.exitCode
    t.after(() => {
      process.exitCode = prevExitCode
    })
    process.exitCode = undefined
    main(tmp)
    assert.equal(process.exitCode, 1)

    rmSync(forkAbs)
    process.exitCode = undefined
    main(tmp)
    assert.equal(process.exitCode, undefined)

    // Live repository scan + CLI execution must pass with 0 violations.
    assert.deepEqual(scanRepoForSpawnForks(), [])
    const cli = spawnSync(process.execPath, [SCRIPT_PATH, '--quiet'], {
      encoding: 'utf8',
    })
    assert.equal(cli.status, 0, cli.stderr)
  })
})
