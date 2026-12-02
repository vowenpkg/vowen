import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  rowStatus,
  statusColors,
  setupSelection,
  canUseVisual,
} from '../../../../src/vowen/wizard/model.mts'

test('status colors distinguish enabled, attention, optional, disabled, errors and neutral', () => {
  const states = [
    [{ installed: true }, 'enabled', '#34a853'],
    [{ selected: true }, 'attention', '#fbbc05'],
    [{ optional: true }, 'optional', '#c4b5fd'],
    [{ disabled: 'Needs dispatcher' }, 'disabled', '#9aa0a6'],
    [{ error: 'Local conflict' }, 'error', '#ea4335'],
    [{}, 'neutral', '#4285f4'],
  ] as const
  for (const [input, kind, color] of states) {
    const status = rowStatus(input)
    assert.equal(status.kind, kind)
    assert.equal(statusColors[status.kind], color)
  }
  assert.equal(
    rowStatus({ selected: true, disabled: 'Unavailable' }).kind,
    'disabled',
  )
  assert.equal(rowStatus({ installed: true, error: 'Broken' }).kind, 'error')
})

test('a disabled snapshot never enters the setup plan', () => {
  assert.equal(
    setupSelection([true, true, false], 0, true, false).snapshot,
    false,
  )
})

test('GitHub coverage opt-in selects its workflow snippet', () => {
  const selection = setupSelection([true, true, false], 0, false, true)
  assert.ok(selection.ids.includes('coverage/github-code-quality'))
  assert.equal(selection.githubCoverage, true)
})

test('Vowen Mono Masked font opt-in selects its font asset', () => {
  const selection = setupSelection(
    [true, true, false, false, false, false, false, true],
    0,
    false,
    false,
  )
  assert.ok(selection.ids.includes('font/vowen-mono-masked'))
})

test('visual wizard applies terminal defaults and feature gates', () => {
  const input = { isTTY: true } as NodeJS.ReadStream
  const output = { isTTY: true } as NodeJS.WriteStream
  assert.equal(canUseVisual(input, output, { TERM: 'xterm' }), true)
  assert.equal(
    canUseVisual(input, { ...output, rows: 23 } as NodeJS.WriteStream, {
      TERM: 'xterm',
    }),
    false,
  )
  assert.equal(
    canUseVisual(input, { ...output, columns: 79 } as NodeJS.WriteStream, {
      TERM: 'xterm',
    }),
    false,
  )
  assert.equal(canUseVisual(input, output, { TERM: 'dumb' }), false)
  assert.equal(
    canUseVisual(input, output, { TERM: 'xterm', VOWEN_PLAIN: '1' }),
    false,
  )
  assert.equal(
    canUseVisual(input, output, { TERM: 'xterm', VOWEN_PLAIN: '0' }),
    true,
  )
  assert.equal(
    canUseVisual({ isTTY: false } as NodeJS.ReadStream, output, {}),
    false,
  )
})
