import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkScriptOutputs,
  checkScriptOutputsAsync,
  defaultAsyncExec,
  findMisplacedConfigData,
  findUnregisteredOutputs,
  loadOutputsManifest,
  normalizeWithIgnorePatterns,
  runCheckOutputsCli,
  validateOutputsManifest,
  verifyScriptOutput,
  verifyScriptOutputAsync,
} from '../../../../packages/check/code-is-law/check-outputs.mts'

test('normalizeWithIgnorePatterns replaces valid regexes and throws on invalid regex', () => {
  assert.equal(
    normalizeWithIgnorePatterns('ts=12345', ['ts=\\d+']),
    '<IGNORED>',
  )
  assert.throws(
    () => normalizeWithIgnorePatterns('abc', ['[unclosed']),
    /Invalid ignorePattern regex/,
  )
})

test('findMisplacedConfigData flags *.generated.* inside .config/ and ignores absent .config/', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-config-data-'))
  try {
    assert.deepEqual(findMisplacedConfigData(root), [])
    mkdirSync(path.join(root, '.config/sub'), { recursive: true })
    writeFileSync(path.join(root, '.config/ok.json'), '{}')
    writeFileSync(path.join(root, '.config/sub/snap.generated.json'), '{}')
    assert.deepEqual(findMisplacedConfigData(root), [
      '.config/sub/snap.generated.json',
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-outputs.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})

test('checkScriptOutputsAsync verifies outputs in parallel and handles all failure modes', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-outputs-async-'))
  try {
    mkdirSync(path.join(root, '.config'), { recursive: true })
    mkdirSync(path.join(root, 'scripts'), { recursive: true })
    mkdirSync(path.join(root, 'data'), { recursive: true })
    writeFileSync(
      path.join(root, 'scripts/gen.mts'),
      'import { writeFileSync } from "node:fs"\nconst idx = process.argv.indexOf("--out")\nif (idx >= 0) writeFileSync(process.argv[idx + 1]!, "hello\\n")\n',
    )
    writeFileSync(path.join(root, 'data/out1.generated.txt'), 'hello\n')
    writeFileSync(path.join(root, 'data/out2.generated.txt'), 'hello\n')
    writeFileSync(
      path.join(root, '.config/script-outputs.json'),
      JSON.stringify({
        schemaVersion: 1,
        outputs: [
          {
            output: 'data/out1.generated.txt',
            generator: 'scripts/gen.mts',
            checkArgs: ['--check'],
          },
          {
            output: 'data/out2.generated.txt',
            generator: 'scripts/gen.mts',
            outputFlag: '--out',
          },
        ],
      }),
    )

    const okSummary = await checkScriptOutputsAsync(root, { concurrency: 2 })
    assert.equal(okSummary.ok, true)
    assert.equal(okSummary.checked, 2)

    const syncSummary = checkScriptOutputs(root, {
      filterOutput: 'data/out1.generated.txt',
    })
    assert.equal(syncSummary.ok, true)

    // Precondition and failure branches
    const badExt = await verifyScriptOutputAsync(root, {
      output: 'data/out1.generated.txt',
      generator: 'scripts/gen.js',
    })
    assert.equal(badExt.ok, false)

    const missingGen = await verifyScriptOutputAsync(root, {
      output: 'data/out1.generated.txt',
      generator: 'scripts/missing.mts',
    })
    assert.equal(missingGen.ok, false)

    const missingOut = await verifyScriptOutputAsync(root, {
      output: 'data/missing.generated.txt',
      generator: 'scripts/gen.mts',
    })
    assert.equal(missingOut.ok, false)

    const missingMode = await verifyScriptOutputAsync(root, {
      output: 'data/out1.generated.txt',
      generator: 'scripts/gen.mts',
    })
    assert.equal(missingMode.ok, false)

    const failedCheckArgs = await verifyScriptOutputAsync(
      root,
      {
        output: 'data/out1.generated.txt',
        generator: 'scripts/gen.mts',
        checkArgs: ['--check'],
      },
      async () => ({ status: 2, stderr: '' }),
    )
    assert.equal(failedCheckArgs.ok, false)

    const failedTempDiff = await verifyScriptOutputAsync(
      root,
      {
        output: 'data/out2.generated.txt',
        generator: 'scripts/gen.mts',
        outputFlag: '--out',
      },
      async () => ({ status: 1, stderr: 'boom' }),
    )
    assert.equal(failedTempDiff.ok, false)

    writeFileSync(path.join(root, 'data/out2.generated.txt'), 'stale\n')
    const staleTempDiff = await verifyScriptOutputAsync(root, {
      output: 'data/out2.generated.txt',
      generator: 'scripts/gen.mts',
      outputFlag: '--out',
    })
    assert.equal(staleTempDiff.ok, false)
    assert.match(staleTempDiff.reason ?? '', /differs/)

    const execErr = await defaultAsyncExec(
      process.execPath,
      ['-e', 'process.exit(3)'],
      root,
    )
    assert.equal(execErr.status, 3)

    const manifestViolations = validateOutputsManifest({
      schemaVersion: 1,
      outputs: [
        { output: 'data/a.generated.json', generator: 'scripts/a.mts' },
        { output: 'data/a.generated.json', generator: 'scripts/b.js' },
        { output: '.config/c.generated.json', generator: 'scripts/c.mts' },
      ],
    })
    assert.deepEqual(
      manifestViolations.map(v => v.rule),
      ['duplicate-output-entry', 'non-mts-generator', 'output-in-config-dir'],
    )

    // Sync verification paths, CLI modes, and manifest error handling
    assert.equal(runCheckOutputsCli(['--output', 'data/out1.generated.txt'], root), 0)
    assert.equal(
      runCheckOutputsCli(['--output', 'data/out1.generated.txt', '--json'], root),
      0,
    )
    assert.equal(
      verifyScriptOutput(root, {
        output: 'data/out1.generated.txt',
        generator: 'scripts/gen.js',
      }).ok,
      false,
    )
    assert.equal(
      verifyScriptOutput(root, {
        output: 'data/out1.generated.txt',
        generator: 'scripts/missing.mts',
      }).ok,
      false,
    )
    assert.equal(
      verifyScriptOutput(root, {
        output: 'data/missing.generated.txt',
        generator: 'scripts/gen.mts',
      }).ok,
      false,
    )
    assert.equal(
      verifyScriptOutput(root, {
        output: 'data/out1.generated.txt',
        generator: 'scripts/gen.mts',
      }).ok,
      false,
    )
    assert.equal(
      verifyScriptOutput(
        root,
        {
          output: 'data/out1.generated.txt',
          generator: 'scripts/gen.mts',
          checkArgs: ['--check'],
        },
        () => ({ status: 2, stderr: '' }),
      ).ok,
      false,
    )
    assert.equal(
      verifyScriptOutput(
        root,
        {
          output: 'data/out2.generated.txt',
          generator: 'scripts/gen.mts',
          outputFlag: '--out',
        },
        () => ({ status: 1, stderr: 'sync boom' }),
      ).ok,
      false,
    )
    // Stale data/out2.generated.txt + unregistered generated output + outputDirs
    mkdirSync(path.join(root, 'reports'), { recursive: true })
    writeFileSync(path.join(root, 'reports/unreg.html'), '<html/>')
    writeFileSync(path.join(root, 'data/unreg.generated.json'), '{}')
    assert.deepEqual(
      findUnregisteredOutputs(root, {
        schemaVersion: 1,
        outputDirs: [{ dir: 'reports', ext: '.html' }],
        outputs: [],
      }),
      [
        'data/out1.generated.txt',
        'data/out2.generated.txt',
        'data/unreg.generated.json',
        'reports/unreg.html',
      ],
    )
    assert.equal(runCheckOutputsCli([], root), 1)
    assert.equal(
      verifyScriptOutput(root, {
        output: 'data/out2.generated.txt',
        generator: 'scripts/gen.mts',
        outputFlag: '--out',
      }).ok,
      false,
    )
    writeFileSync(path.join(root, 'data/out2.generated.txt'), 'hello\n')
    assert.equal(
      verifyScriptOutput(root, {
        output: 'data/out2.generated.txt',
        generator: 'scripts/gen.mts',
        outputFlag: '--out',
      }).ok,
      true,
    )

    assert.throws(
      () => loadOutputsManifest(root, '.config/does-not-exist.json'),
      /Missing script-outputs manifest/,
    )
    writeFileSync(path.join(root, '.config/bad-manifest.json'), '{"nope":1}')
    assert.throws(
      () => loadOutputsManifest(root, '.config/bad-manifest.json'),
      /Invalid manifest/,
    )

    // Empty-stderr failure fallbacks, filtered async run, and non-numeric spawn failure
    const syncEmptyFail = verifyScriptOutput(
      root,
      {
        output: 'data/out2.generated.txt',
        generator: 'scripts/gen.mts',
        outputFlag: '--out',
      },
      () => ({ status: 2, stderr: '' }),
    )
    assert.equal(syncEmptyFail.ok, false)
    assert.match(syncEmptyFail.reason ?? '', /exited with status 2/)

    const asyncEmptyFail = await verifyScriptOutputAsync(
      root,
      {
        output: 'data/out2.generated.txt',
        generator: 'scripts/gen.mts',
        outputFlag: '--out',
      },
      async () => ({ status: 3, stderr: '' }),
    )
    assert.equal(asyncEmptyFail.ok, false)
    assert.match(asyncEmptyFail.reason ?? '', /exited with status 3/)

    const filteredAsync = await checkScriptOutputsAsync(root, {
      filterOutput: 'data/out1.generated.txt',
      runner: async () => ({ status: 0, stderr: '' }),
    })
    assert.equal(filteredAsync.checked, 1)
    assert.deepEqual(filteredAsync.unregistered, [])

    const enoentAsync = await defaultAsyncExec(
      '/nonexistent-vowen-binary-xyz',
      [],
      root,
    )
    assert.equal(enoentAsync.status, 1)

    writeFileSync(
      path.join(root, 'scripts/sigkill.mts'),
      'process.kill(process.pid, "SIGTERM")\n',
    )
    const sigRes = verifyScriptOutput(root, {
      output: 'data/out1.generated.txt',
      generator: 'scripts/sigkill.mts',
      checkArgs: ['--check'],
    })
    assert.equal(sigRes.ok, false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-outputs.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
