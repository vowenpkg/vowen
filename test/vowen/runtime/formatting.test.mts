import assert from 'node:assert/strict'
import test from 'node:test'

import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '../../../.vowen/scripts/json/format.mts'
import {
  getDefaultFormatting as getCheckFormatting,
  stringifyWithFormatting as stringifyCheckJson,
} from '../../../.vowen/scripts/check/_shared/utils.mts'
import { renderCodexHooksConfig } from '../../../.vowen/scripts/setup/codex/run.mts'
import { stripAnsi } from '../../../.vowen/scripts/term/ansi/strip.mts'

test('JSON formatting defaults to two spaces and LF with a trailing newline', () => {
  assert.deepEqual(getDefaultFormatting(), { indent: 2, newline: '\n' })
  assert.equal(
    stringifyWithFormatting({ enabled: true }, getDefaultFormatting()),
    '{\n  "enabled": true\n}\n',
  )
})

test('JSON formatting honors indent and newline options', () => {
  assert.equal(
    stringifyWithFormatting(
      { enabled: true },
      { indent: '\t', newline: '\r\n' },
    ),
    '{\r\n\t"enabled": true\r\n}\r\n',
  )
})

test('existing check and Codex consumers link to the category formatter', () => {
  assert.deepEqual(getCheckFormatting(), getDefaultFormatting())
  assert.equal(
    stringifyCheckJson({ linked: true }, getDefaultFormatting()),
    stringifyWithFormatting({ linked: true }, getDefaultFormatting()),
  )

  const output = renderCodexHooksConfig({
    spec: {
      command: 'codex-hook',
      events: new Map(),
      generatedDescription: 'test',
      timeoutSeconds: 30,
    },
  })
  assert.equal(output, '{\n  "description": "test",\n  "hooks": {}\n}\n')
})

test('ANSI stripping removes CSI and OSC escape sequences', () => {
  assert.equal(
    stripAnsi('\u001b[31mred\u001b[0m \u001b]0;title\u0007plain'),
    'red plain',
  )
  assert.equal(stripAnsi('before\u001b]0;title\u001b\\after'), 'beforeafter')
})
