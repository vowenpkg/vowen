import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import {
  getScriptArgs,
  getScriptLogger,
  scriptStdio,
  writeScriptStderr,
  writeScriptStdout,
} from '../../../.vowen/scripts/process/script-output.mts'

test('script arguments remove only the JSON routing flag', () => {
  assert.deepEqual(
    getScriptArgs({ argv: ['--json', '--name', 'value', '--json=all'] }),
    ['--name', 'value', '--json=all'],
  )
})

test('script logger routes normal output to stdout and JSON output to stderr', () => {
  const output: string[] = []
  const errors: string[] = []
  const stdout = process.stdout.write
  const stderr = process.stderr.write
  process.stdout.write = ((chunk: string | Uint8Array) => {
    output.push(String(chunk))
    return true
  }) as typeof process.stdout.write
  process.stderr.write = ((chunk: string | Uint8Array) => {
    errors.push(String(chunk))
    return true
  }) as typeof process.stderr.write
  try {
    getScriptLogger({ argv: [] }).info('informational')
    getScriptLogger({ argv: [] }).log('plain')
    getScriptLogger({ argv: [] }).success('done')
    getScriptLogger({ argv: ['--json'] }).info('json info')
    getScriptLogger({ argv: ['--json'] }).log('json')
    getScriptLogger({ argv: ['--json'] }).success('json done')
    getScriptLogger({ argv: ['--json'] }).error('problem')
  } finally {
    process.stdout.write = stdout
    process.stderr.write = stderr
  }
  assert.deepEqual(output, ['informational\n', 'plain\n', 'done\n'])
  assert.deepEqual(errors, [
    'json info\n',
    'json\n',
    'json done\n',
    'problem\n',
  ])
})

test('JSON stdio preserves input while moving inherited stdout to stderr', () => {
  const input = ['pipe', 'pipe', 'pipe'] as const
  assert.equal(scriptStdio('pipe', { argv: [] }), 'pipe')
  assert.deepEqual(scriptStdio('inherit', { argv: ['--json'] }), [
    'inherit',
    2,
    'inherit',
  ])
  assert.deepEqual(scriptStdio(input, { argv: ['--json'] }), [
    'pipe',
    'pipe',
    'pipe',
  ])
  assert.deepEqual(
    scriptStdio(['pipe', 'inherit', 'pipe'], { argv: ['--json'] }),
    ['pipe', 2, 'pipe'],
  )
})

test('write helpers send text to the expected stream', () => {
  const output: string[] = []
  const errors: string[] = []
  const stdout = process.stdout.write
  const stderr = process.stderr.write
  const argv = process.argv
  process.stdout.write = ((chunk: string | Uint8Array) => {
    output.push(String(chunk))
    return true
  }) as typeof process.stdout.write
  process.stderr.write = ((chunk: string | Uint8Array) => {
    errors.push(String(chunk))
    return true
  }) as typeof process.stderr.write
  try {
    process.argv = argv.filter(arg => arg !== '--json')
    assert.equal(writeScriptStdout('plain'), true)
    assert.equal(writeScriptStderr('diagnostic'), true)
    process.argv = [...argv, '--json']
    assert.equal(writeScriptStdout('json'), true)
  } finally {
    process.argv = argv
    process.stdout.write = stdout
    process.stderr.write = stderr
  }
  assert.deepEqual(output, ['plain'])
  assert.deepEqual(errors, ['diagnostic', 'json'])
})
