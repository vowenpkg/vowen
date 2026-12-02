import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  readCodexHooksSpec,
  renderCodexHooksConfig,
} from '../../../../../.vowen/scripts/setup/codex/run.mts'

test('readCodexHooksSpec reads the default repo config.json spec', () => {
  const spec = readCodexHooksSpec()
  assert.equal(typeof spec.command, 'string')
  assert.ok(spec.command.length > 0)
  assert.equal(typeof spec.generatedDescription, 'string')
  assert.equal(typeof spec.timeoutSeconds, 'number')
  assert.ok(spec.events.size > 0)
  assert.equal(spec.events.get('PreToolUse')?.matcher, '.*')
  assert.equal(spec.events.get('SessionStart')?.matcher, undefined)
})

test('readCodexHooksSpec parses custom spec files with and without matchers', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-codex-spec-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const specPath = path.join(dir, 'config.json')
  writeFileSync(
    specPath,
    JSON.stringify({
      command: 'node hook.mts',
      generatedDescription: 'Generated hooks',
      timeoutSeconds: 15,
      events: {
        PreToolUse: { matcher: 'Bash' },
        Stop: {},
      },
    }),
  )

  const spec = readCodexHooksSpec({ specPath })
  assert.equal(spec.command, 'node hook.mts')
  assert.equal(spec.generatedDescription, 'Generated hooks')
  assert.equal(spec.timeoutSeconds, 15)
  assert.deepEqual(spec.events.get('PreToolUse'), { matcher: 'Bash' })
  assert.deepEqual(spec.events.get('Stop'), { matcher: undefined })
})

test('readCodexHooksSpec validates JSON syntax and every required field', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-codex-invalid-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const writeSpec = (name: string, content: string): string => {
    const filePath = path.join(dir, name)
    writeFileSync(filePath, content)
    return filePath
  }

  assert.throws(
    () => readCodexHooksSpec({ specPath: path.join(dir, 'missing.json') }),
    /Invalid Codex hooks spec.*unparseable JSON/u,
  )
  assert.throws(
    () => readCodexHooksSpec({ specPath: writeSpec('bad.json', '{bad') }),
    /Invalid Codex hooks spec.*unparseable JSON/u,
  )
  assert.throws(
    () => readCodexHooksSpec({ specPath: writeSpec('null.json', 'null') }),
    /Invalid Codex hooks spec.*non-object/u,
  )
  assert.throws(
    () => readCodexHooksSpec({ specPath: writeSpec('prim.json', '"str"') }),
    /Invalid Codex hooks spec.*non-object/u,
  )
  assert.throws(
    () =>
      readCodexHooksSpec({
        specPath: writeSpec(
          'empty-cmd.json',
          JSON.stringify({
            command: '',
            generatedDescription: 'd',
            timeoutSeconds: 10,
            events: {},
          }),
        ),
      }),
    /Invalid Codex hooks spec.*command.*non-empty command/u,
  )
  assert.throws(
    () =>
      readCodexHooksSpec({
        specPath: writeSpec(
          'bad-cmd.json',
          JSON.stringify({
            command: 123,
            generatedDescription: 'd',
            timeoutSeconds: 10,
            events: {},
          }),
        ),
      }),
    /Invalid Codex hooks spec.*command.*non-empty command/u,
  )
  assert.throws(
    () =>
      readCodexHooksSpec({
        specPath: writeSpec(
          'bad-desc.json',
          JSON.stringify({
            command: 'run',
            generatedDescription: 42,
            timeoutSeconds: 10,
            events: {},
          }),
        ),
      }),
    /Invalid Codex hooks spec.*generatedDescription.*wanted a string/u,
  )
  assert.throws(
    () =>
      readCodexHooksSpec({
        specPath: writeSpec(
          'bad-timeout.json',
          JSON.stringify({
            command: 'run',
            generatedDescription: 'desc',
            timeoutSeconds: '10',
            events: {},
          }),
        ),
      }),
    /Invalid Codex hooks spec.*timeoutSeconds.*wanted a number/u,
  )
  assert.throws(
    () =>
      readCodexHooksSpec({
        specPath: writeSpec(
          'null-events.json',
          JSON.stringify({
            command: 'run',
            generatedDescription: 'desc',
            timeoutSeconds: 10,
            events: null,
          }),
        ),
      }),
    /Invalid Codex hooks spec.*events.*non-object/u,
  )
  assert.throws(
    () =>
      readCodexHooksSpec({
        specPath: writeSpec(
          'str-events.json',
          JSON.stringify({
            command: 'run',
            generatedDescription: 'desc',
            timeoutSeconds: 10,
            events: 'oops',
          }),
        ),
      }),
    /Invalid Codex hooks spec.*events.*non-object/u,
  )
  assert.throws(
    () =>
      readCodexHooksSpec({
        specPath: writeSpec(
          'null-event-entry.json',
          JSON.stringify({
            command: 'run',
            generatedDescription: 'desc',
            timeoutSeconds: 10,
            events: { Stop: null },
          }),
        ),
      }),
    /Invalid Codex hook event.*events\.Stop.*non-object/u,
  )
  assert.throws(
    () =>
      readCodexHooksSpec({
        specPath: writeSpec(
          'bad-matcher.json',
          JSON.stringify({
            command: 'run',
            generatedDescription: 'desc',
            timeoutSeconds: 10,
            events: { PreToolUse: { matcher: 99 } },
          }),
        ),
      }),
    /Invalid Codex hook matcher.*events\.PreToolUse\.matcher.*wanted a string/u,
  )
})

test('renderCodexHooksConfig renders default and custom specs accurately', () => {
  const defaultRendered = renderCodexHooksConfig()
  assert.ok(defaultRendered.endsWith('\n'))
  const defaultParsed = JSON.parse(defaultRendered) as {
    description: string
    hooks: Record<
      string,
      Array<{
        matcher?: string
        hooks: Array<{ command: string; timeout: number; type: string }>
      }>
    >
  }
  assert.equal(typeof defaultParsed.description, 'string')
  assert.equal(defaultParsed.hooks['PreToolUse']?.[0]?.matcher, '.*')
  assert.equal(defaultParsed.hooks['SessionStart']?.[0]?.matcher, undefined)

  const customRendered = renderCodexHooksConfig({
    spec: {
      command: 'node runner.mts',
      generatedDescription: 'Custom codex hooks',
      timeoutSeconds: 20,
      events: new Map([
        ['PreToolUse', { matcher: '.*' }],
        ['Stop', {}],
      ]),
    },
  })
  assert.equal(
    customRendered,
    `${JSON.stringify(
      {
        description: 'Custom codex hooks',
        hooks: {
          PreToolUse: [
            {
              matcher: '.*',
              hooks: [
                {
                  command: 'node runner.mts PreToolUse',
                  timeout: 20,
                  type: 'command',
                },
              ],
            },
          ],
          Stop: [
            {
              hooks: [
                {
                  command: 'node runner.mts Stop',
                  timeout: 20,
                  type: 'command',
                },
              ],
            },
          ],
        },
      },
      null,
      2,
    )}\n`,
  )
})
