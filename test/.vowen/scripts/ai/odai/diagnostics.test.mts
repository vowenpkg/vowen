import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it, mock } from 'node:test'

import {
  collectOdaiDiagnostics,
  main,
  selectOdaiModelState,
} from '../../../../../.vowen/scripts/ai/odai/diagnostics.mts'

const TARGET_PATH = path.resolve(
  process.cwd(),
  '.vowen/scripts/ai/odai/diagnostics.mts',
)

describe('odai/diagnostics', () => {
  it('selects model counters, known flags, and enterprise policy safely', () => {
    assert.deepEqual(selectOdaiModelState(null), {
      __proto__: null,
      counters: {},
      flags: [],
      enterprisePolicy: 'unknown',
    })

    assert.deepEqual(
      selectOdaiModelState({
        optimization_guide: {
          on_device: {
            performance_class: 3,
            model_crash_count: 1.5,
            timeout_count: '2',
          },
          gen_ai_local_foundational_model_settings: 1.25,
        },
        browser: {
          enabled_labs_experiments: 'not-an-array',
        },
      }),
      {
        __proto__: null,
        counters: { performance_class: 3 },
        flags: [],
        enterprisePolicy: 'unknown',
      },
    )

    assert.deepEqual(
      selectOdaiModelState({
        optimization_guide: {
          on_device: {
            performance_class: 4,
            model_crash_count: 0,
            timeout_count: 2,
          },
          gen_ai_local_foundational_model_settings: 0,
        },
        browser: {
          enabled_labs_experiments: [
            'gemma4-for-built-in-ai@1',
            'unrelated-flag@9',
            'prompt-api-for-gemini-nano@1',
          ],
        },
      }),
      {
        __proto__: null,
        counters: {
          performance_class: 4,
          model_crash_count: 0,
          timeout_count: 2,
        },
        flags: ['gemma4-for-built-in-ai@1', 'prompt-api-for-gemini-nano@1'],
        enterprisePolicy: 0,
      },
    )
  })

  it('collects diagnostics across unreadable, directory, oversized, invalid, and valid Local State files', t => {
    const missingDir = path.join(
      os.tmpdir(),
      `vowen-odai-diag-missing-${process.pid}-${Date.now()}`,
    )
    const missingDiag = collectOdaiDiagnostics(missingDir)
    assert.equal(missingDiag.freeDiskBytes, null)
    assert.deepEqual(missingDiag.state, {
      __proto__: null,
      status: 'unreadable',
    })

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-odai-diag-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const localStatePath = path.join(dir, 'Local State')

    const noFileDiag = collectOdaiDiagnostics(dir)
    assert.equal(typeof noFileDiag.freeDiskBytes, 'number')
    assert.deepEqual(noFileDiag.state, {
      __proto__: null,
      status: 'unreadable',
    })

    mkdirSync(localStatePath)
    assert.deepEqual(collectOdaiDiagnostics(dir).state, {
      __proto__: null,
      status: 'unreadable',
    })
    rmSync(localStatePath, { recursive: true, force: true })

    writeFileSync(localStatePath, '{bad json')
    assert.deepEqual(collectOdaiDiagnostics(dir).state, {
      __proto__: null,
      status: 'unreadable',
    })

    writeFileSync(localStatePath, JSON.stringify(['not', 'an', 'object']))
    assert.deepEqual(collectOdaiDiagnostics(dir).state, {
      __proto__: null,
      status: 'invalid',
    })

    writeFileSync(localStatePath, Buffer.alloc(4_194_305, 0x20))
    assert.deepEqual(collectOdaiDiagnostics(dir).state, {
      __proto__: null,
      status: 'oversized',
    })

    writeFileSync(
      localStatePath,
      JSON.stringify({
        optimization_guide: {
          on_device: { performance_class: 5 },
          gen_ai_local_foundational_model_settings: 1,
        },
        browser: {
          enabled_labs_experiments: ['optimization-guide-on-device-model@2'],
        },
      }),
    )
    const validDiag = collectOdaiDiagnostics(dir)
    assert.equal(validDiag.state.status, 'read')
    assert.deepEqual(validDiag.state.model, {
      __proto__: null,
      counters: { performance_class: 5 },
      flags: ['optimization-guide-on-device-model@2'],
      enterprisePolicy: 1,
    })
  })

  it('requires a profile argument or ODAI_CHROME_USER_DATA_DIR and checks runner capacity', t => {
    const hadPrev = Object.hasOwn(process.env, 'ODAI_CHROME_USER_DATA_DIR')
    const prevValue = process.env['ODAI_CHROME_USER_DATA_DIR']
    t.after(() => {
      if (hadPrev) {
        process.env['ODAI_CHROME_USER_DATA_DIR'] = prevValue
      } else {
        delete process.env['ODAI_CHROME_USER_DATA_DIR']
      }
    })

    delete process.env['ODAI_CHROME_USER_DATA_DIR']
    assert.throws(() => main([]), /Odai diagnostics require the model profile/u)

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-odai-diag-main-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(path.join(dir, 'Local State'), JSON.stringify({}))

    process.env['ODAI_CHROME_USER_DATA_DIR'] = dir
    const fromEnv = main([])
    assert.equal(fromEnv.exitCode, 0)
    assert.ok(fromEnv.data)

    const fakeCpu = {
      model: 'mock',
      speed: 2400,
      times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 },
    }
    const cpusMock = mock.method(os, 'cpus', () => [
      fakeCpu,
      fakeCpu,
      fakeCpu,
      fakeCpu,
    ])
    const totalMemMock = mock.method(os, 'totalmem', () => 16_000 * 1_048_576)
    const availMock = mock.method(os, 'availableParallelism', () => 4)
    const freeMemMock = mock.method(os, 'freemem', () => 8000 * 1_048_576)
    t.after(() => {
      cpusMock.mock.restore()
      totalMemMock.mock.restore()
      availMock.mock.restore()
      freeMemMock.mock.restore()
    })

    const okCapacity = main(['--profile', dir, '--check-capacity'])
    assert.equal(okCapacity.exitCode, 0)

    cpusMock.mock.mockImplementation(() => [fakeCpu, fakeCpu])
    const lowCpu = main(['--profile', dir, '--check-capacity'])
    assert.equal(lowCpu.exitCode, 1)
    assert.match(lowCpu.error ?? '', /Saw 2 CPU cores and 16000 MiB RAM/u)

    cpusMock.mock.mockImplementation(() => [fakeCpu, fakeCpu, fakeCpu, fakeCpu])
    totalMemMock.mock.mockImplementation(() => 14_999 * 1_048_576)
    const lowMem = main(['--profile', dir, '--check-capacity'])
    assert.equal(lowMem.exitCode, 1)
    assert.match(lowMem.error ?? '', /Saw 4 CPU cores and 14999 MiB RAM/u)
  })

  it('executes the CLI entrypoint in a subprocess', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-odai-diag-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(path.join(dir, 'Local State'), JSON.stringify({}))

    const describeRes = spawnSync(
      process.execPath,
      [TARGET_PATH, '--describe', '--json'],
      { encoding: 'utf8' },
    )
    assert.equal(describeRes.status, 0, describeRes.stderr)
    const manifest = JSON.parse(describeRes.stdout) as { description?: string }
    assert.match(manifest.description ?? '', /reports machine capacity/u)

    const runRes = spawnSync(
      process.execPath,
      [TARGET_PATH, '--profile', dir, '--json'],
      { encoding: 'utf8' },
    )
    assert.equal(runRes.status, 0, runRes.stderr)
    const output = JSON.parse(runRes.stdout) as {
      exitCode: number
      data: { state: { status: string } }
    }
    assert.equal(output.exitCode, 0)
    assert.equal(output.data.state.status, 'read')
  })
})
