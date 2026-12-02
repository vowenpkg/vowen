import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  discoverEntryScripts,
  isEntryScriptSource,
} from '../../../../.vowen/scripts/entry-scripts/discovery.mts'

function makeTempRepo(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-entry-discovery-'))
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

describe('entry-scripts/discovery', () => {
  it('classifies entry script sources', () => {
    assert.equal(
      isEntryScriptSource('export const x = 1', { explicit: true }),
      true,
    )
    assert.equal(
      isEntryScriptSource('#!/usr/bin/env node\nconsole.log(1)'),
      true,
    )
    assert.equal(
      isEntryScriptSource(
        'if (isMainModule(import.meta.url)) { runMain(main, META) }',
      ),
      true,
    )
    assert.equal(isEntryScriptSource('function main() {}\nmain()'), true)
    assert.equal(
      isEntryScriptSource('export function helper() { return 1 }'),
      false,
    )
  })

  it('discovers scripts without package.json and filters never-gated or library files', t => {
    const repoRoot = makeTempRepo(t)
    mkdirSync(path.join(repoRoot, 'scripts', 'tmp'), { recursive: true })

    writeFileSync(
      path.join(repoRoot, 'scripts', 'shebang.mts'),
      '#!/usr/bin/env node\nfunction (',
    )
    writeFileSync(
      path.join(repoRoot, 'scripts', 'guarded.mts'),
      'function main() {}\nif (isMainModule(import.meta.url)) { runMain(main, META) }\n',
    )
    writeFileSync(
      path.join(repoRoot, 'scripts', 'runs.mts'),
      'function main() {}\nmain()\n',
    )
    writeFileSync(
      path.join(repoRoot, 'scripts', 'helper.mts'),
      'export const helper = 42\n',
    )
    writeFileSync(
      path.join(repoRoot, 'scripts', 'tmp', 'ignored.mts'),
      '#!/usr/bin/env node\n',
    )

    const discovered = discoverEntryScripts({ repoRoot })
    const byFile = new Map(discovered.map(entry => [entry.file, entry]))

    assert.deepEqual([...byFile.keys()].toSorted(), [
      'scripts/guarded.mts',
      'scripts/runs.mts',
      'scripts/shebang.mts',
    ])
    assert.equal(byFile.get('scripts/shebang.mts')?.parseable, false)
    assert.equal(byFile.get('scripts/guarded.mts')?.parseable, true)
    assert.equal(byFile.get('scripts/runs.mts')?.parseable, true)
  })

  it('reads package.json scripts, tolerates invalid shapes, and reports unreadable targets', t => {
    const repoRoot = makeTempRepo(t)
    mkdirSync(path.join(repoRoot, 'tools'), { recursive: true })
    writeFileSync(
      path.join(repoRoot, 'tools', 'cli.mts'),
      'export const ok = true\n',
    )
    writeFileSync(
      path.join(repoRoot, 'tools', 'skip.mjs'),
      'console.log("mjs")\n',
    )

    writeFileSync(path.join(repoRoot, 'package.json'), 'null')
    assert.deepEqual(discoverEntryScripts({ repoRoot }), [])

    writeFileSync(
      path.join(repoRoot, 'package.json'),
      JSON.stringify({ scripts: 'not-an-object' }),
    )
    assert.deepEqual(discoverEntryScripts({ repoRoot }), [])

    writeFileSync(
      path.join(repoRoot, 'package.json'),
      JSON.stringify({
        scripts: {
          badType: 123,
          chain:
            'node tools/cli.mts && node tools/skip.mjs && node tools/missing.mts',
        },
      }),
    )

    const discovered = discoverEntryScripts({ repoRoot })
    const byFile = new Map(discovered.map(entry => [entry.file, entry]))

    assert.deepEqual([...byFile.keys()].toSorted(), [
      'tools/cli.mts',
      'tools/missing.mts',
    ])
    assert.deepEqual(byFile.get('tools/cli.mts'), {
      file: 'tools/cli.mts',
      parseable: true,
      text: 'export const ok = true\n',
    })
    assert.deepEqual(byFile.get('tools/missing.mts'), {
      file: 'tools/missing.mts',
      parseable: false,
      text: undefined,
    })
  })

  it('defaults repoRoot to the repository root when omitted', () => {
    const discovered = discoverEntryScripts()
    assert.equal(Array.isArray(discovered), true)
    assert.equal(discovered.length > 0, true)
  })
})
