import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import Module from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  buildConfig,
  errorMatches,
  fixtureFilename,
  resolveOxlintBinary,
  runOxlintFiles,
} from '../../../../../../.config/oxlint-plugin/lib/rule/oxlint-runner.mts'

describe('rule-tester-oxlint-runner', () => {
  it('builds single-rule config with and without options', () => {
    const plain = JSON.parse(buildConfig('no-default-export')) as {
      jsPlugins: string[]
      rules: Record<string, unknown>
    }
    assert.equal(plain.jsPlugins.length, 1)
    assert.equal(plain.rules['vowen/no-default-export'], 'error')

    const withOpts = JSON.parse(
      buildConfig('no-default-export', { allow: true }),
    ) as {
      rules: Record<string, unknown>
    }
    assert.deepEqual(withOpts.rules['vowen/no-default-export'], [
      'error',
      { allow: true },
    ])
  })

  it('derives fixture filenames and matches error specs', () => {
    assert.equal(fixtureFilename({ code: '' }), 'fixture.ts')
    assert.equal(
      fixtureFilename({ code: '', filename: 'custom.mts' }),
      'custom.mts',
    )

    assert.equal(errorMatches({ messageId: 'foo' }, { messageId: 'foo' }), true)
    assert.equal(
      errorMatches({ messageId: 'foo' }, { messageId: 'bar' }),
      false,
    )
    assert.equal(
      errorMatches({ message: 'bad code' }, { message: 'very bad code here' }),
      true,
    )
    assert.equal(errorMatches({ messageId: 'foo' }, { message: 'x' }), true)
    assert.equal(errorMatches({ message: 'missing' }, { message: 'x' }), false)
    assert.equal(errorMatches({}, { message: 'x' }), false)
  })

  it('resolves oxlint binary and handles missing or malformed package metadata', async () => {
    const resolved = resolveOxlintBinary()
    assert.equal(typeof resolved, 'string')
    assert.ok(resolved && resolved.length > 0)

    const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'oxlint-resolve-test-'))
    const modRecord = Module as unknown as Record<string, unknown>
    const origResolve = modRecord['_resolveFilename'] as (
      ...args: unknown[]
    ) => string
    try {
      // Missing package.
      modRecord['_resolveFilename'] = (
        request: unknown,
        ...rest: unknown[]
      ) => {
        if (request === 'oxlint/package.json') {
          throw new Error('Cannot find module')
        }
        return origResolve(request, ...rest)
      }
      assert.equal(resolveOxlintBinary(), undefined)

      // Package with no bin field.
      const pkgPath = path.join(tmpdir, 'package.json')
      await writeFile(pkgPath, JSON.stringify({ name: 'oxlint' }))
      modRecord['_resolveFilename'] = (
        request: unknown,
        ...rest: unknown[]
      ) => {
        if (request === 'oxlint/package.json') {
          return pkgPath
        }
        return origResolve(request, ...rest)
      }
      assert.equal(resolveOxlintBinary(), undefined)

      // Package with string bin field.
      await writeFile(pkgPath, JSON.stringify({ bin: 'bin/oxlint.mjs' }))
      assert.equal(resolveOxlintBinary(), path.join(tmpdir, 'bin/oxlint.mjs'))

      // Package with fallback first entry in bin object.
      await writeFile(pkgPath, JSON.stringify({ bin: { alt: 'bin/alt.mjs' } }))
      assert.equal(resolveOxlintBinary(), path.join(tmpdir, 'bin/alt.mjs'))

      // Package with malformed JSON.
      await writeFile(pkgPath, '{bad json')
      assert.equal(resolveOxlintBinary(), undefined)
    } finally {
      modRecord['_resolveFilename'] = origResolve
      await rm(tmpdir, { force: true, recursive: true })
    }
  })

  it('parses whole-buffer, array, line-delimited, retry, and failure outputs from oxlint', async () => {
    const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'oxlint-runner-test-'))
    const modeFile = path.join(tmpdir, 'mode.txt')
    const countFile = path.join(tmpdir, 'count.txt')
    const fakeBin = path.join(tmpdir, 'fake-oxlint.mjs')
    const configPath = path.join(tmpdir, '.oxlintrc.json')
    const fixturePath = path.join(tmpdir, 'fixture.ts')
    try {
      await writeFile(configPath, '{}')
      await writeFile(fixturePath, 'const x = 1\n')
      await writeFile(
        fakeBin,
        `import { readFileSync, writeFileSync } from 'node:fs'
const mode = readFileSync(${JSON.stringify(modeFile)}, 'utf8').trim()
if (mode === 'object') {
  const hasFix = process.argv.includes('--fix')
  console.log(JSON.stringify({
    diagnostics: [
      { filename: 'a.ts', message: 'm1', ruleId: 'vowen/my-rule' },
      { filename: 'b.ts', message: 'm2', ruleId: 'plugin/my-rule' },
      { filename: 'c.ts', message: 'm3', ruleId: 'my-rule' },
      { code: 'socket(my-rule)', filename: 'd.ts', message: 'm4' },
      { code: 'custom(my-rule)', filename: 'e.ts', message: 'm5' },
      { filename: 'f.ts', message: 'skip', ruleId: 'vowen/other' },
    ],
    fix: hasFix,
  }))
} else if (mode === 'array') {
  console.log(JSON.stringify([
    {},
    { diagnostics: [{ filename: 'a.ts', message: 'arr', ruleId: 'vowen/my-rule' }] },
  ]))
} else if (mode === 'lines') {
  console.log('{not valid json')
  console.log('human header')
  console.log('')
  console.log(JSON.stringify({ filename: 'a.ts', message: 'line1', ruleId: 'vowen/my-rule' }))
  console.log(JSON.stringify({ filename: 'b.ts', message: 'other', ruleId: 'vowen/other' }))
} else if (mode === 'retry') {
  const n = Number(readFileSync(${JSON.stringify(countFile)}, 'utf8').trim() || '0') + 1
  writeFileSync(${JSON.stringify(countFile)}, String(n))
  if (n >= 2) {
    console.log(JSON.stringify({ diagnostics: [{ filename: 'a.ts', message: 'retried', ruleId: 'vowen/my-rule' }] }))
  }
} else if (mode === 'empty') {
  console.error('starved')
} else if (mode === 'signal') {
  process.kill(process.pid, 'SIGTERM')
}
`,
      )

      await writeFile(modeFile, 'object')
      const objDiags = runOxlintFiles({
        configPath,
        fix: true,
        fixturePaths: [fixturePath],
        oxlintBin: fakeBin,
        ruleName: 'my-rule',
      })
      assert.equal(objDiags.length, 5)

      await writeFile(modeFile, 'array')
      const arrDiags = runOxlintFiles({
        configPath,
        fix: false,
        fixturePaths: [fixturePath],
        oxlintBin: fakeBin,
        ruleName: 'my-rule',
      })
      assert.equal(arrDiags.length, 1)

      await writeFile(modeFile, 'lines')
      const lineDiags = runOxlintFiles({
        configPath,
        fix: false,
        fixturePaths: [fixturePath],
        oxlintBin: fakeBin,
        ruleName: 'my-rule',
      })
      assert.equal(lineDiags.length, 1)

      await writeFile(modeFile, 'retry')
      await writeFile(countFile, '0')
      const retryDiags = runOxlintFiles({
        configPath,
        fix: false,
        fixturePaths: [fixturePath],
        oxlintBin: fakeBin,
        ruleName: 'my-rule',
      })
      assert.equal(retryDiags.length, 1)

      await writeFile(modeFile, 'empty')
      assert.throws(() =>
        runOxlintFiles({
          configPath,
          fix: false,
          fixturePaths: [fixturePath],
          oxlintBin: fakeBin,
          ruleName: 'my-rule',
        }),
      )

      await writeFile(modeFile, 'signal')
      assert.throws(() =>
        runOxlintFiles({
          configPath,
          fix: false,
          fixturePaths: [fixturePath],
          oxlintBin: fakeBin,
          ruleName: 'my-rule',
        }),
      )

      // Native .exe path that fails to spawn (hits spawn error + .exe branch).
      assert.throws(() =>
        runOxlintFiles({
          configPath,
          fix: false,
          fixturePaths: [fixturePath],
          oxlintBin: path.join(tmpdir, 'nonexistent-oxlint.exe'),
          ruleName: 'my-rule',
        }),
      )
    } finally {
      await rm(tmpdir, { force: true, recursive: true })
    }
  })
})
