import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { parseShell } from '../../../../.vowen/scripts/shell/parse.mts'

describe('parseShell', () => {
  it('tokenizes plain commands and quoted arguments', () => {
    assert.deepEqual(parseShell('echo "hello world" \'single\''), [
      'echo',
      'hello world',
      'single',
    ])
    assert.deepEqual(parseShell(''), [])
  })

  it('preserves shell operators and comments', () => {
    assert.deepEqual(parseShell('ls -la | grep foo && echo ok # done'), [
      'ls',
      '-la',
      { op: '|' },
      'grep',
      'foo',
      { op: '&&' },
      'echo',
      'ok',
      { comment: ' done' },
    ])
  })

  it('parses glob patterns', () => {
    assert.deepEqual(parseShell('ls *.mts'), [
      'ls',
      { op: 'glob', pattern: '*.mts' },
    ])
  })

  it('expands environment variables from a record', () => {
    assert.deepEqual(
      parseShell('echo $GREETING ${TARGET} $MISSING', {
        GREETING: 'hi',
        TARGET: 'world',
      }),
      ['echo', 'hi', 'world', ''],
    )
  })

  it('expands environment variables from a lookup function', () => {
    const lookup = (key: string): string | undefined =>
      key === 'NAME' ? 'vowen' : undefined
    assert.deepEqual(parseShell('echo $NAME $OTHER', lookup), [
      'echo',
      'vowen',
      '',
    ])
  })
})
