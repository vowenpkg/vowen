import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import Module from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  RuleTester,
  groupDiagnosticsByFixture,
  runOxlint,
  sleepSync,
} from '../../../../../../.config/oxlint-plugin/lib/rule/tester.mts'

describe('rule-tester', () => {
  it('sleeps synchronously and groups diagnostics by fixture path', () => {
    sleepSync(1)

    const p1 = path.resolve('tmp-a/fixture.ts')
    const p2 = path.resolve('tmp-b/fixture.ts')
    const grouped = groupDiagnosticsByFixture(
      [p1, p2],
      [{ filename: p1, message: 'err', ruleId: 'vowen/r' }],
    )
    assert.equal(grouped.get(p1)?.length, 1)
    assert.equal(grouped.get(p2)?.length, 0)

    assert.throws(() =>
      groupDiagnosticsByFixture([p1], [{ message: 'no file' }]),
    )
    assert.throws(() =>
      groupDiagnosticsByFixture([p1], [{ filename: p2, message: 'unknown' }]),
    )
  })

  it('runs single-fixture oxlint with and without autofix', async () => {
    const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'oxlint-single-test-'))
    const fakeBin = path.join(tmpdir, 'fake-oxlint.mjs')
    const configPath = path.join(tmpdir, '.oxlintrc.json')
    const fixturePath = path.join(tmpdir, 'fixture.ts')
    try {
      await writeFile(configPath, '{}')
      await writeFile(fixturePath, 'before\n')
      await writeFile(
        fakeBin,
        `import { writeFileSync } from 'node:fs'
if (process.argv.includes('--fix')) {
  writeFileSync(${JSON.stringify(fixturePath)}, 'after\\n')
}
console.log(JSON.stringify({
  diagnostics: [{ filename: ${JSON.stringify(fixturePath)}, message: 'found', ruleId: 'vowen/r' }],
}))
`,
      )

      const noFix = runOxlint({
        configPath,
        fix: false,
        fixturePath,
        oxlintBin: fakeBin,
        ruleName: 'r',
      })
      assert.equal(noFix.diagnostics.length, 1)
      assert.equal(noFix.output, undefined)

      const withFix = runOxlint({
        configPath,
        fix: true,
        fixturePath,
        oxlintBin: fakeBin,
        ruleName: 'r',
      })
      assert.equal(withFix.diagnostics.length, 1)
      assert.equal(withFix.output, 'after\n')
    } finally {
      await rm(tmpdir, { force: true, recursive: true })
    }
  })

  it('skips gracefully when oxlint binary cannot be resolved', () => {
    const modRecord = Module as unknown as Record<string, unknown>
    const origResolve = modRecord['_resolveFilename'] as (
      ...args: unknown[]
    ) => string
    const origWarn = console.warn
    const warnings: unknown[] = []
    console.warn = (...args: unknown[]) => {
      warnings.push(args)
    }
    modRecord['_resolveFilename'] = (request: unknown, ...rest: unknown[]) => {
      if (request === 'oxlint/package.json') {
        throw new Error('missing')
      }
      return origResolve(request, ...rest)
    }
    try {
      new RuleTester().run(
        'no-use-strict-in-esm',
        {},
        { invalid: [], valid: [] },
      )
      assert.equal(warnings.length, 1)
    } finally {
      modRecord['_resolveFilename'] = origResolve
      console.warn = origWarn
    }
  })

  it('executes RuleTester valid, invalid, autofix, and failure paths', async () => {
    const tester = new RuleTester()

    // Real oxlint smoke check for valid cases.
    tester.run(
      'no-use-strict-in-esm',
      {},
      {
        invalid: [],
        valid: [{ code: 'export const x = 1\n', filename: 'mod.mts' }],
      },
    )

    // Exercise all RuleTester invalid/autofix/failure branches using a fake oxlint bin.
    const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'oxlint-rt-test-'))
    const pkgPath = path.join(tmpdir, 'package.json')
    const fakeBin = path.join(tmpdir, 'fake-oxlint.mjs')
    const modRecord = Module as unknown as Record<string, unknown>
    const origResolve = modRecord['_resolveFilename'] as (
      ...args: unknown[]
    ) => string
    try {
      await writeFile(pkgPath, JSON.stringify({ bin: 'fake-oxlint.mjs' }))
      await writeFile(
        fakeBin,
        `import { readFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
const fix = args.includes('--fix')
const files = []
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--config' || args[i] === '-f') {
    i += 1
    continue
  }
  if (args[i] === '--fix') continue
  files.push(args[i])
}
const diagnostics = []
for (const file of files) {
  const text = readFileSync(file, 'utf8')
  if (text.includes('TRIGGER')) {
    diagnostics.push({
      filename: file,
      message: 'Triggered rule',
      messageId: 'triggered',
      ruleId: 'vowen/test-rule',
    })
    if (fix) {
      writeFileSync(file, text.replace('TRIGGER', 'FIXED'))
    }
  }
}
console.log(JSON.stringify({ diagnostics }))
`,
      )
      modRecord['_resolveFilename'] = (
        request: unknown,
        ...rest: unknown[]
      ) => {
        if (request === 'oxlint/package.json') {
          return pkgPath
        }
        return origResolve(request, ...rest)
      }

      // Passing suite with packageJson, sibling files, ruleOptions, and autofix.
      tester.run(
        'test-rule',
        {},
        {
          invalid: [
            {
              code: 'const a = TRIGGER\n',
              errors: [{ messageId: 'triggered' }],
              filename: 'mod.mts',
              output: 'const a = FIXED\n',
            },
          ],
          ruleOptions: { strict: true },
          valid: [
            {
              code: 'export const x = 1\n',
              files: { 'nested/extra.txt': 'ok\n' },
              filename: 'mod.mts',
              packageJson: { name: 'fixture-pkg', type: 'module' },
            },
          ],
        },
      )

      // Valid case unexpectedly produces finding (named + unnamed).
      assert.throws(() =>
        tester.run(
          'test-rule',
          {},
          {
            invalid: [],
            valid: [{ code: 'TRIGGER\n', name: 'unexpected-finding' }],
          },
        ),
      )
      assert.throws(() =>
        tester.run(
          'test-rule',
          {},
          { invalid: [], valid: [{ code: 'TRIGGER\n' }] },
        ),
      )

      // Invalid case wrong finding count (named + unnamed).
      assert.throws(() =>
        tester.run(
          'test-rule',
          {},
          {
            invalid: [
              {
                code: 'clean\n',
                errors: [{ messageId: 'triggered' }],
                name: 'wrong-count',
              },
            ],
            valid: [],
          },
        ),
      )
      assert.throws(() =>
        tester.run(
          'test-rule',
          {},
          {
            invalid: [
              { code: 'clean\n', errors: [{ messageId: 'triggered' }] },
            ],
            valid: [],
          },
        ),
      )

      // Invalid case error mismatch (named + unnamed).
      assert.throws(() =>
        tester.run(
          'test-rule',
          {},
          {
            invalid: [
              {
                code: 'TRIGGER\n',
                errors: [{ message: 'never matches' }],
                name: 'mismatch',
              },
            ],
            valid: [],
          },
        ),
      )
      assert.throws(() =>
        tester.run(
          'test-rule',
          {},
          {
            invalid: [
              { code: 'TRIGGER\n', errors: [{ message: 'never matches' }] },
            ],
            valid: [],
          },
        ),
      )

      // Autofix mismatch (named + unnamed).
      assert.throws(() =>
        tester.run(
          'test-rule',
          {},
          {
            invalid: [
              {
                code: 'TRIGGER\n',
                errors: [{ messageId: 'triggered' }],
                name: 'bad-fix',
                output: 'wrong output\n',
              },
            ],
            valid: [],
          },
        ),
      )
      assert.throws(() =>
        tester.run(
          'test-rule',
          {},
          {
            invalid: [
              {
                code: 'TRIGGER\n',
                errors: [{ messageId: 'triggered' }],
                output: 'wrong output\n',
              },
            ],
            valid: [],
          },
        ),
      )
    } finally {
      modRecord['_resolveFilename'] = origResolve
      await rm(tmpdir, { force: true, recursive: true })
    }
  })
})
