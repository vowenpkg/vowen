import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  CI_OUTPUT_LEVELS,
  classifyCiOutputLine,
  filterCiOutput,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/run-script/filter-output.mts'

const moduleUrl = new URL(
  '../../../../../../../../template/base/universal/.github/actions/vowen/run-script/filter-output.mts',
  import.meta.url,
)
const modulePath = fileURLToPath(moduleUrl)

describe('classifyCiOutputLine', () => {
  it('classifies quality failures as warnings', () => {
    assert.equal(classifyCiOutputLine('oxlint check failed'), 'warnings')
    assert.equal(classifyCiOutputLine('oxfmt failure detected'), 'warnings')
    assert.equal(classifyCiOutputLine('lint ✖ 2 problems'), 'warnings')
    assert.equal(classifyCiOutputLine('format × mismatch'), 'warnings')
  })

  it('classifies error, warning, verbose, info, failure, and unknown lines', () => {
    assert.equal(
      classifyCiOutputLine('\u001B[31m::error::boom\u001B[0m'),
      'errors',
    )
    assert.equal(classifyCiOutputLine('CRITICAL shutdown'), 'errors')
    assert.equal(classifyCiOutputLine('Fatal crash'), 'errors')
    assert.equal(classifyCiOutputLine('Error: bad config'), 'errors')
    assert.equal(classifyCiOutputLine('src/a.ts(1,1): error TS2304'), 'errors')
    assert.equal(classifyCiOutputLine('Unhandled Exception'), 'errors')
    assert.equal(classifyCiOutputLine('AssertionError: expected 1'), 'errors')
    assert.equal(classifyCiOutputLine('ERR_PNPM_NO_MATCH'), 'errors')
    assert.equal(classifyCiOutputLine('npm ERR! code 1'), 'errors')

    assert.equal(classifyCiOutputLine('::warning::deprecated'), 'warnings')
    assert.equal(classifyCiOutputLine('⚠ slow build'), 'warnings')
    assert.equal(classifyCiOutputLine('build warning emitted'), 'warnings')
    assert.equal(classifyCiOutputLine('warn: check lockfile'), 'warnings')
    assert.equal(classifyCiOutputLine('warning: unused import'), 'warnings')

    assert.equal(classifyCiOutputLine('::debug::trace step'), 'verbose')
    assert.equal(classifyCiOutputLine('debug starting worker'), 'verbose')
    assert.equal(classifyCiOutputLine('trace entering phase'), 'verbose')

    assert.equal(classifyCiOutputLine('::notice::cached'), 'info')
    assert.equal(classifyCiOutputLine('ⓘ metadata'), 'info')
    assert.equal(classifyCiOutputLine('ℹ ready'), 'info')
    assert.equal(classifyCiOutputLine('info starting task'), 'info')
    assert.equal(classifyCiOutputLine('[log] step complete'), 'info')
    assert.equal(classifyCiOutputLine('[success] all good'), 'info')

    assert.equal(classifyCiOutputLine('test suite failed'), 'errors')
    assert.equal(classifyCiOutputLine('task failure'), 'errors')
    assert.equal(classifyCiOutputLine('✖ test failed'), 'errors')
    assert.equal(classifyCiOutputLine('× suite aborted'), 'errors')

    assert.equal(classifyCiOutputLine('plain status line'), undefined)
  })
})

describe('filterCiOutput', () => {
  it('filters lines by level, skips empty lines, and extracts warning annotations', () => {
    const sample = [
      '',
      'plain line',
      'info building',
      'warn: stale cache',
      '\u001B[33mprefix ::warning::keep annotation\u001B[0m',
      'Error: broken build',
      'debug noisy detail',
    ].join('\r\n')

    assert.deepEqual(filterCiOutput(sample), {
      hidden: 4,
      lines: ['::warning::keep annotation', 'Error: broken build'],
    })

    assert.deepEqual(filterCiOutput(sample, { logLevel: 'warnings' }), {
      hidden: 3,
      lines: [
        'warn: stale cache',
        '::warning::keep annotation',
        'Error: broken build',
      ],
    })

    assert.deepEqual(filterCiOutput(sample, { logLevel: 'info' }), {
      hidden: 2,
      lines: [
        'info building',
        'warn: stale cache',
        '::warning::keep annotation',
        'Error: broken build',
      ],
    })

    assert.deepEqual(filterCiOutput(sample, { logLevel: 'verbose' }), {
      hidden: 0,
      lines: [
        'plain line',
        'info building',
        'warn: stale cache',
        '::warning::keep annotation',
        'Error: broken build',
        'debug noisy detail',
      ],
    })

    assert.deepEqual(CI_OUTPUT_LEVELS, [
      'errors',
      'warnings',
      'info',
      'verbose',
    ])
  })
})

describe('filter-output CLI entrypoint', () => {
  it('supports --describe, --json, plain output, empty output, and validates args', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'filter-output-cli-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const logFile = path.join(dir, 'ci.log')
    writeFileSync(logFile, 'plain line\nwarn: heads up\nError: exploded\n')

    const emptyLogFile = path.join(dir, 'empty.log')
    writeFileSync(emptyLogFile, 'plain line only\n')

    const describeRes = spawnSync(
      process.execPath,
      [modulePath, '--describe'],
      { encoding: 'utf8' },
    )
    assert.equal(describeRes.status, 0)
    assert.match(describeRes.stdout, /Filter captured CI output/)

    const jsonRes = spawnSync(
      process.execPath,
      [modulePath, '--input', logFile, '--loglevel', 'warnings', '--json'],
      { encoding: 'utf8' },
    )
    assert.equal(jsonRes.status, 0)
    assert.deepEqual(JSON.parse(jsonRes.stdout), {
      hidden: 1,
      lines: ['warn: heads up', 'Error: exploded'],
    })

    const textRes = spawnSync(
      process.execPath,
      [modulePath, '--input', logFile],
      { encoding: 'utf8' },
    )
    assert.equal(textRes.status, 0)
    assert.equal(textRes.stdout, 'Error: exploded\n')

    const quietRes = spawnSync(
      process.execPath,
      [modulePath, '--input', emptyLogFile],
      { encoding: 'utf8' },
    )
    assert.equal(quietRes.status, 0)
    assert.equal(quietRes.stdout, '')

    const missingInput = spawnSync(process.execPath, [modulePath], {
      encoding: 'utf8',
    })
    assert.equal(missingInput.status, 1)
    assert.match(missingInput.stderr, /needs --input <path>/)

    const badLevel = spawnSync(
      process.execPath,
      [modulePath, '--input', logFile, '--loglevel', 'nope'],
      { encoding: 'utf8' },
    )
    assert.equal(badLevel.status, 1)
    assert.match(badLevel.stderr, /--loglevel must be one of/)

    const asLib = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `process.argv[1] = ${JSON.stringify(path.join(dir, 'other.mts'))}; await import(${JSON.stringify(pathToFileURL(modulePath).href)});`,
      ],
      { encoding: 'utf8' },
    )
    assert.equal(asLib.status, 0)
    assert.equal(asLib.stdout, '')
  })
})
