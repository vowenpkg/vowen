import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { vowenSourceSpecifier } from '../../../../../../.config/oxlint-plugin/_shared/inject-import.mts'
import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-async-spawn/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-async-spawn', () => {
  it('flags core child_process spawn/spawnSync imports and member calls', () => {
    const expectedSpecifier = vowenSourceSpecifier(
      path.join(os.tmpdir(), 'dummy', 'cases', 'invalid-0', 'fixture.ts'),
      '.vowen/scripts/process/child-process.mts',
    )

    new RuleTester().run('prefer-async-spawn', rule, {
      valid: [
        {
          code: "import { spawn } from '../process/child-process.mts'\nexport { spawn }\n",
        },
        {
          code: "// prefer-async-spawn: sync-required\nimport { spawnSync } from 'node:child_process'\nexport { spawnSync }\n",
        },
        {
          code: "import { spawn } from 'node:child_process'\nconst child = spawn('node', ['-v'], { detached: true })\nchild.on('close', () => {})\n",
        },
        {
          code: "export function ok(getCp: () => { spawnSync: (c: string) => void }, runner: { spawnSync: (c: string) => void }, mod: { other: { spawnSync: (c: string) => void } }) {\n  foo()\n  cp['spawnSync']()\n  cp.execSync('ls')\n  getCp().spawnSync('git')\n  runner.spawnSync('git')\n  mod.other.spawnSync('git')\n}\n",
        },
        {
          code: "// prefer-async-spawn: sync-required\ncp.spawnSync('git', ['status'])\n",
        },
      ],
      invalid: [
        {
          code: "import { exec, spawnSync } from 'node:child_process'\nexport { exec, spawnSync }\n",
          errors: [{ messageId: 'importBanned' }],
          output: null,
        },
        {
          code: "import { spawnSync } from 'node:child_process'\nexport { spawnSync }\n",
          errors: [{ messageId: 'importBanned' }],
          output: `import { spawnSync } from '${expectedSpecifier}'\nexport { spawnSync }\n`,
        },
        {
          code: "import { spawn, spawnSync } from 'node:child_process'\nconst keepRef = spawn\nspawn('a', [], { stdio: 'inherit' })\nspawn('a', [], { detached: true })\nconst notDetached = spawn('a', [], { detached: false })\nconst live = spawn('a', [], { detached: true })\nlive.once('exit', () => {})\nexport { keepRef, notDetached, spawnSync }\n",
          errors: [{ messageId: 'importBanned' }],
          output: null,
        },
        {
          code: "cp.spawnSync('git', ['status'])\n",
          errors: [{ messageId: 'callBanned' }],
          output: null,
        },
        {
          code: "mod.cp.spawnSync('git', ['status'])\n",
          errors: [{ messageId: 'callBanned' }],
          output: null,
        },
      ],
    })
  })

  it('handles missing getDeclaredVariables on sourceCode', () => {
    const reports: unknown[] = []
    const visitor = rule.create({
      filename: 'src/app.ts',
      sourceCode: {
        getCommentsBefore: () => [],
        getCommentsAfter: () => [],
      },
      report: (d: unknown) => {
        reports.push(d)
      },
    } as never)

    visitor.ImportDeclaration({
      type: 'ImportDeclaration',
      source: { value: 'node:child_process' },
      specifiers: [
        {
          type: 'ImportSpecifier',
          imported: { type: 'Identifier', name: 'spawn' },
          local: { type: 'Identifier', name: 'spawn' },
        },
      ],
    } as never)
    assert.equal(reports.length, 1)
  })
})
