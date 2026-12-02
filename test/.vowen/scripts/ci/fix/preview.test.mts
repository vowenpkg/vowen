import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as PreviewModule from '../../../../../.vowen/scripts/ci/fix/preview.mts'
import type { ScriptMeta } from '../../../../../.vowen/scripts/process/main/run.mts'

interface MockPreviewState {
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
}

const STATE_KEY = Symbol.for('vowen.test.ciFixPreview.state')
const state: MockPreviewState = {
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[STATE_KEY] = state

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../../.vowen/scripts/ci/fix/preview.mts',
  ),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:ci-fix-preview-is-main' }
      }
      if (specifier === '../../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:ci-fix-preview-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:ci-fix-preview-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:ci-fix-preview-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.ciFixPreview.state')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { main, previewCiFixAdmission, previewCiFixSnapshot, SCRIPT_META } =
  (await import(TARGET_URL)) as typeof PreviewModule

function validAdmissionPayload(mode: 'running' | 'stopped' = 'running') {
  return {
    control: {
      mode,
      epoch: 1,
      policyRevision: 'v1',
      actor: 'ci-bot',
      updatedAtMs: 1000,
    },
    context: {
      expectedEpoch: 1,
      expectedPolicyRevision: 'v1',
      nowMs: 2000,
      observedAtMs: 1500,
      maxAgeMs: 1000,
    },
  }
}

function validAggregateSnapshot() {
  return {
    schemaVersion: 1,
    revision: 3,
    control: {
      mode: 'stopped',
      epoch: 1,
      policyRevision: 'v1',
      actor: 'ci-bot',
      updatedAtMs: 1000,
    },
    tasks: [],
    reservations: [],
    outbox: [],
    operations: [],
  }
}

describe('ci/fix/preview', () => {
  after(() => {
    hook.deregister()
    delete (globalThis as Record<PropertyKey, unknown>)[STATE_KEY]
  })

  it('registers entrypoint with runMain and invokes main via process.argv', async t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta, SCRIPT_META)

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ci-preview-entry-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const inputFile = path.join(dir, 'input.json')
    writeFileSync(inputFile, JSON.stringify(validAdmissionPayload()), 'utf8')

    const originalArgv = process.argv
    t.after(() => {
      process.argv = originalArgv
    })
    process.argv = ['node', 'preview.mts', '--input', inputFile, '--json']

    const result = await state.runMainCalls[0]?.fn()
    assert.deepEqual(result, {
      exitCode: 0,
      data: {
        decision: {
          admitted: true,
          snapshot: validAdmissionPayload().control,
        },
        previewOnly: true,
        durable: false,
        writeAuthorized: false,
      },
    })
  })

  it('validates admission preview inputs across error and decision paths', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ci-preview-admit-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const missing = await previewCiFixAdmission(path.join(dir, 'missing.json'))
    assert.equal(missing.exitCode, 2)
    assert.match(missing.error ?? '', /unreadable or malformed JSON/)

    const badJsonFile = path.join(dir, 'bad.json')
    writeFileSync(badJsonFile, '{bad', 'utf8')
    const badJson = await previewCiFixAdmission(badJsonFile)
    assert.equal(badJson.exitCode, 2)

    for (const raw of ['null', '[]', '"str"', '123']) {
      const file = path.join(
        dir,
        `non-obj-${Buffer.from(raw).toString('hex')}.json`,
      )
      writeFileSync(file, raw, 'utf8')
      const res = await previewCiFixAdmission(file)
      assert.equal(res.exitCode, 2)
      assert.match(res.error ?? '', /non-object/)
    }

    for (const payload of [
      { context: {} },
      { control: {}, context: null },
      { control: {}, context: [] },
      { control: {}, context: 'bad' },
    ]) {
      const file = path.join(dir, 'missing-fields.json')
      writeFileSync(file, JSON.stringify(payload), 'utf8')
      const res = await previewCiFixAdmission(file)
      assert.equal(res.exitCode, 2)
      assert.match(res.error ?? '', /missing control or context/)
    }

    const badControlFile = path.join(dir, 'bad-control.json')
    writeFileSync(
      badControlFile,
      JSON.stringify({
        control: { mode: 'stopped' },
        context: validAdmissionPayload().context,
      }),
      'utf8',
    )
    const badControl = await previewCiFixAdmission(badControlFile)
    assert.equal(badControl.exitCode, 2)
    assert.match(badControl.error ?? '', /incomplete or malformed fields/)

    const badContextFile = path.join(dir, 'bad-context.json')
    writeFileSync(
      badContextFile,
      JSON.stringify({
        control: validAdmissionPayload().control,
        context: { expectedEpoch: 0 },
      }),
      'utf8',
    )
    const badContext = await previewCiFixAdmission(badContextFile)
    assert.equal(badContext.exitCode, 2)

    const stoppedFile = path.join(dir, 'stopped.json')
    writeFileSync(
      stoppedFile,
      JSON.stringify(validAdmissionPayload('stopped')),
      'utf8',
    )
    const stopped = await previewCiFixAdmission(stoppedFile)
    assert.equal(stopped.exitCode, 0)
    assert.deepEqual(stopped.data, {
      decision: { admitted: false, reason: 'control is stopped' },
      previewOnly: true,
      durable: false,
      writeAuthorized: false,
    })
  })

  it('previews valid aggregate snapshots and rejects invalid ones', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ci-preview-snap-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const snapshotFile = path.join(dir, 'snapshot.json')
    writeFileSync(
      snapshotFile,
      JSON.stringify(validAggregateSnapshot()),
      'utf8',
    )
    const ok = await previewCiFixSnapshot(snapshotFile)
    assert.equal(ok.exitCode, 0)
    assert.deepEqual(ok.data, {
      previewOnly: true,
      durable: false,
      writeAuthorized: false,
      summary: {
        revision: 3,
        controlMode: 'stopped',
        tasks: 0,
        reservations: 0,
        outbox: 0,
        operations: 0,
      },
    })

    const badSnapshotFile = path.join(dir, 'bad-snapshot.json')
    writeFileSync(badSnapshotFile, JSON.stringify({ schemaVersion: 2 }), 'utf8')
    const invalid = await previewCiFixSnapshot(badSnapshotFile)
    assert.equal(invalid.exitCode, 2)
    assert.match(invalid.error ?? '', /Snapshot preview failed/)
  })

  it('handles main CLI option parsing and validation', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ci-preview-main-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const snapshotFile = path.join(dir, 'snapshot.json')
    writeFileSync(
      snapshotFile,
      JSON.stringify(validAggregateSnapshot()),
      'utf8',
    )
    const snapshotResult = await main({ argv: ['--snapshot', snapshotFile] })
    assert.equal(snapshotResult.exitCode, 0)

    await assert.rejects(
      () =>
        main({ argv: ['--snapshot', snapshotFile, '--input', snapshotFile] }),
      /conflicting or empty input/,
    )
    await assert.rejects(
      () => main({ argv: ['--snapshot', '   '] }),
      /conflicting or empty input/,
    )
    await assert.rejects(() => main({ argv: [] }), /missing file path/)
    await assert.rejects(
      () => main({ argv: ['--input', '  '] }),
      /missing file path/,
    )
  })
})
