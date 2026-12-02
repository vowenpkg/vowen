import assert from 'node:assert/strict'
import test from 'node:test'
import { Writable } from 'node:stream'

import { Console } from '../../.config/rolldown/snapshot-console-shim.mts'

function capture() {
  const chunks: string[] = []
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(String(chunk))
      callback()
    },
  })
  return { chunks, stream }
}

test('snapshot console routes formatted output to configured streams', () => {
  const stdout = capture()
  const stderr = capture()
  const output = new Console({ stdout: stdout.stream, stderr: stderr.stream })

  output.log('value: %d', 42)
  output.warn('careful')

  assert.deepEqual(stdout.chunks, ['value: 42\n'])
  assert.deepEqual(stderr.chunks, ['careful\n'])
})

test('snapshot console counts and times labels on custom streams', () => {
  const stdout = capture()
  const output = new Console({
    stdout: stdout.stream,
    stderr: capture().stream,
  })

  output.count('hooks')
  output.count('hooks')
  output.time('dispatch')
  output.timeEnd('dispatch')

  assert.equal(stdout.chunks[0], 'hooks: 1\n')
  assert.equal(stdout.chunks[1], 'hooks: 2\n')
  assert.match(stdout.chunks[2] ?? '', /^dispatch: [\d.]+ms\n$/)
})
