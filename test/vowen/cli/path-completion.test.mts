import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { suggestSync } from '@optique/core/parser'

import { parser } from '../../../src/vowen/cli.mts'
import { pathValue } from '../../../src/vowen/path.mts'

test('pathValue parses, formats, sets metavar, and yields native file suggestions', () => {
  const dirParser = pathValue({ type: 'directory' })
  assert.equal(dirParser.metavar, 'DIR')
  assert.deepEqual(dirParser.parse('/tmp/demo'), {
    success: true,
    value: '/tmp/demo',
  })
  assert.equal(dirParser.format('/tmp/demo'), '/tmp/demo')
  assert.deepEqual(
    [...(dirParser.suggest?.('./pa') ?? [])],
    [{ kind: 'file', type: 'directory', pattern: './pa' }],
  )

  const jsonParser = pathValue({
    type: 'file',
    extensions: ['.json'],
    includeHidden: true,
    metavar: 'JSON_FILE',
  })
  assert.equal(jsonParser.metavar, 'JSON_FILE')
  assert.deepEqual(
    [...(jsonParser.suggest?.('cfg') ?? [])],
    [
      {
        kind: 'file',
        type: 'file',
        pattern: 'cfg',
        extensions: ['.json'],
        includeHidden: true,
      },
    ],
  )
})

test('vowen CLI parser emits native file completion suggestions for path options', () => {
  const p = parser()
  assert.deepEqual(suggestSync(p, ['setup', '--root', './pa']), [
    { kind: 'file', type: 'directory', pattern: './pa' },
  ])
  assert.deepEqual(suggestSync(p, ['codemod', 'x', '--file', 'src/']), [
    { kind: 'file', type: 'file', pattern: 'src/' },
  ])
  assert.deepEqual(suggestSync(p, ['migrate-settings', '--source', 'set']), [
    {
      kind: 'file',
      type: 'file',
      pattern: 'set',
      extensions: ['.json'],
    },
  ])
  assert.deepEqual(suggestSync(p, ['agents', '--source', '~/']), [
    { kind: 'file', type: 'any', pattern: '~/' },
  ])
  assert.deepEqual(suggestSync(p, ['install', '--home', '/tmp/']), [
    { kind: 'file', type: 'directory', pattern: '/tmp/' },
  ])
})

test('built dist/bin/vowen.cjs emits native __FILE__ directives without @optique/run', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  }
  assert.equal(pkg.dependencies?.['@optique/run'], undefined)
  assert.equal(pkg.devDependencies?.['@optique/run'], undefined)

  const dirRes = spawnSync(
    process.execPath,
    ['dist/bin/vowen.cjs', '--completion', 'bash', 'setup', '--root', './pa'],
    { encoding: 'utf8' },
  )
  assert.equal(dirRes.status, 0)
  assert.match(dirRes.stdout, /__FILE__:directory::\.\/pa/u)

  const jsonRes = spawnSync(
    process.execPath,
    [
      'dist/bin/vowen.cjs',
      '--completion',
      'bash',
      'migrate-settings',
      '--source',
      'cfg',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(jsonRes.status, 0)
  assert.match(jsonRes.stdout, /__FILE__:file:json:cfg/u)
})
