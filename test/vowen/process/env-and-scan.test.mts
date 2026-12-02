import assert from 'node:assert/strict'
import test from 'node:test'

import { safeProcessEnv } from '../../../.vowen/scripts/process/safe-env.mts'
import {
  envRemovedKey,
  envRemovedKeys,
  envSetKey,
  sourceFunctions,
  spawnProgram,
  stripNoise,
} from '../../../.vowen/scripts/process/spawn-env-scan.mts'

test('safe process environment exposes the live Node environment', () => {
  assert.equal(safeProcessEnv(), process.env)
})

test('source scanner finds Rust and JavaScript function blocks in order', () => {
  const source = [
    'pub async fn rust_fn() {',
    '  command.env("TOKEN", value);',
    '}',
    'export async function jsFn() {',
    '  const text = "} not a block";',
    '  spawn("git", []);',
    '}',
  ].join('\n')
  const functions = sourceFunctions(source)
  assert.deepEqual(
    functions.map(({ name, firstLine }) => [name, firstLine]),
    [
      ['rust_fn', 1],
      ['jsFn', 4],
    ],
  )
  assert.equal(functions[1]!.bodyLines.length, 4)
})

test('source scanner blanks strings and comments before brace counting', () => {
  assert.equal(
    stripNoise('const value = "{ // literal }"; // comment {'),
    'const value = ""; ',
  )
  assert.deepEqual(
    sourceFunctions(
      "function text() { const value = ' } '; // }\n return value\n}",
    ).map(item => item.bodyLines.length),
    [3],
  )
})

test('environment write scanner distinguishes literal, dynamic, and absent keys', () => {
  assert.equal(envSetKey('.env("TOKEN", value)'), 'TOKEN')
  assert.equal(envSetKey(".env('MODE', value)"), 'MODE')
  assert.equal(envSetKey('.env(key, value)'), '')
  assert.equal(envSetKey('process.env.HOME = home'), 'HOME')
  assert.equal(envSetKey("env['PATH'] = path"), 'PATH')
  assert.equal(
    envSetKey('const copy = { ...process.env, HOME: dir }'),
    undefined,
  )
})

test('environment removal scanner returns literal keys in source order', () => {
  assert.equal(envRemovedKey('.env_remove("TOKEN")'), 'TOKEN')
  assert.equal(envRemovedKey("delete process.env['HOME']"), 'HOME')
  assert.equal(envRemovedKey('delete env.PATH'), 'PATH')
  assert.equal(envRemovedKey('cmd.env_remove(key)'), undefined)
  assert.deepEqual(
    envRemovedKeys([
      'cmd.env_remove("A")',
      'delete env.B',
      'cmd.env_remove(k)',
    ]),
    ['A', 'B'],
  )
})

test('spawn scanner recognizes literal programs and expression programs', () => {
  assert.equal(spawnProgram('Command::new("cargo")'), 'cargo')
  assert.equal(spawnProgram("spawnSync('node', args)"), 'node')
  assert.equal(spawnProgram('spawn(program, args)'), '')
  assert.equal(spawnProgram('const value = 1'), undefined)
})
