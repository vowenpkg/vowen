import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  envRemovedKey,
  envRemovedKeys,
  envSetKey,
  sourceFunctions,
  spawnProgram,
  stripNoise,
} from '../../../../.vowen/scripts/process/spawn-env-scan.mts'

describe('spawn-env-scan', () => {
  it('strips double-quoted, single-quoted, escaped quotes, and comments', () => {
    assert.equal(
      stripNoise('const a = "x \\" { }"; const b = \'y \\\' }\'; // tail { }'),
      'const a = ""; const b = \'\'; ',
    )
    assert.equal(
      stripNoise('plain code { return 1 }'),
      'plain code { return 1 }',
    )
  })

  it('extracts Rust and JS/TS functions in order and skips trailing signatures without bodies', () => {
    const source = [
      'pub(crate) async unsafe fn rust_worker() {',
      '  Command::new("git").env("TOKEN", tok);',
      '}',
      '',
      'export default async function* jsWorker() {',
      '  const nested = () => { return "}"; };',
      '  // ignored }',
      '  spawn("node", []);',
      '}',
      'const notAFunction = 42;',
      'fn trait_signature(x: i32);',
    ].join('\r\n')

    const found = sourceFunctions(source)
    assert.deepEqual(
      found.map(entry => ({
        name: entry.name,
        firstLine: entry.firstLine,
        lineCount: entry.bodyLines.length,
      })),
      [
        { name: 'rust_worker', firstLine: 1, lineCount: 3 },
        { name: 'jsWorker', firstLine: 5, lineCount: 5 },
      ],
    )
  })

  it('ignores function headers whose braces never open before EOF', () => {
    const found = sourceFunctions('export function unclosed()\nreturn 1')
    assert.deepEqual(found, [])
  })

  it('detects literal, dynamic, and non-write environment assignments', () => {
    assert.equal(envSetKey('cmd.env("API_KEY", val)'), 'API_KEY')
    assert.equal(envSetKey("cmd.env('MODE', val)"), 'MODE')
    assert.equal(envSetKey('cmd.envs(envMap)'), '')
    assert.equal(envSetKey('cmd.env(dynamicKey, val)'), '')
    assert.equal(envSetKey('process.env.HOME = "/tmp"'), 'HOME')
    assert.equal(envSetKey('env["PATH"] = "/usr/bin"'), 'PATH')
    assert.equal(envSetKey("process.env['FOO'] = 'bar'"), 'FOO')
    assert.equal(envSetKey('if (process.env.HOME === "/tmp") {}'), undefined)
    assert.equal(
      envSetKey('const copy = { ...process.env, HOME: dir }'),
      undefined,
    )
  })

  it('detects literal environment removals and collects them in order', () => {
    assert.equal(envRemovedKey('cmd.env_remove("SECRET")'), 'SECRET')
    assert.equal(envRemovedKey("cmd.env_remove('TOKEN')"), 'TOKEN')
    assert.equal(envRemovedKey('delete process.env["HOME"]'), 'HOME')
    assert.equal(envRemovedKey("delete env['PATH']"), 'PATH')
    assert.equal(envRemovedKey('delete process.env.SHELL'), 'SHELL')
    assert.equal(envRemovedKey('cmd.env_remove(key)'), undefined)
    assert.equal(envRemovedKey('const x = 1'), undefined)

    assert.deepEqual(
      envRemovedKeys([
        'cmd.env_remove("FIRST")',
        'cmd.env_remove(dynamic)',
        'delete env.SECOND',
        "delete process.env['THIRD']",
      ]),
      ['FIRST', 'SECOND', 'THIRD'],
    )
  })

  it('detects spawned programs from Rust and Node calls', () => {
    assert.equal(spawnProgram('Command::new("cargo")'), 'cargo')
    assert.equal(spawnProgram('Command::new(prog)'), '')
    assert.equal(spawnProgram('execFileSync("git", ["status"])'), 'git')
    assert.equal(spawnProgram("execFile('node', ['-v'])"), 'node')
    assert.equal(spawnProgram('spawnSync(bin, args)'), '')
    assert.equal(spawnProgram('spawn("rg", [])'), 'rg')
    assert.equal(spawnProgram('const x = "spawn"'), undefined)
  })
})
