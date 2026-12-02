import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  main,
  parseKnobs,
  renderGithubEnv,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/setup/export-vowen-env.mts'

const scriptPath = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/setup/export-vowen-env.mts',
    import.meta.url,
  ),
)

const vowenEnvPath = path.join(path.dirname(scriptPath), 'vowen-env.json')

test('parseKnobs validates JSON, non-empty knobs array, and safe name/value entries', () => {
  assert.throws(
    () => parseKnobs('{not-json', 'bad.json'),
    /What: bad\.json is not valid JSON/,
  )

  for (const payload of ['null', '{}', '{"knobs":"nope"}', '{"knobs":[]}']) {
    assert.throws(
      () => parseKnobs(payload, 'empty.json'),
      /What: empty\.json declares no env knobs/,
    )
  }

  for (const badKnob of [
    null,
    { name: 123, value: '1' },
    { name: 'A', value: 1 },
    { name: '', value: '1' },
    { name: 'A=B', value: '1' },
    { name: 'A\nB', value: '1' },
    { name: 'A\rB', value: '1' },
    { name: 'A', value: '1\n2' },
    { name: 'A', value: '1\r2' },
  ]) {
    assert.throws(
      () => parseKnobs(JSON.stringify({ knobs: [badKnob] }), 'knob.json'),
      /What: a knob entry is unusable/,
    )
  }

  const parsed = parseKnobs(
    JSON.stringify({
      knobs: [
        { name: 'DO_NOT_TRACK', value: 'true' },
        { name: 'EMPTY_OK', value: '' },
      ],
    }),
    'ok.json',
  )
  assert.deepEqual(parsed, [
    { name: 'DO_NOT_TRACK', value: 'true' },
    { name: 'EMPTY_OK', value: '' },
  ])
})

test('renderGithubEnv renders NAME=value lines in order', () => {
  assert.deepEqual(
    renderGithubEnv([
      { name: 'DO_NOT_TRACK', value: 'true' },
      { name: 'NO_UPDATE_NOTIFIER', value: '1' },
    ]),
    ['DO_NOT_TRACK=true', 'NO_UPDATE_NOTIFIER=1'],
  )
})

test('main() and direct CLI execution emit vowen-env.json knobs as NAME=value lines', t => {
  const expectedKnobs = parseKnobs(
    readFileSync(vowenEnvPath, 'utf8'),
    vowenEnvPath,
  )
  const expectedOutput = `${renderGithubEnv(expectedKnobs).join('\n')}\n`

  const originalWrite = process.stdout.write
  const chunks: string[] = []
  t.after(() => {
    process.stdout.write = originalWrite
  })
  process.stdout.write = ((chunk: string | Uint8Array) => {
    chunks.push(
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(),
    )
    return true
  }) as typeof process.stdout.write

  main()
  assert.equal(chunks.join(''), expectedOutput)

  const cliRes = spawnSync(process.execPath, [scriptPath], {
    encoding: 'utf8',
  })
  assert.equal(cliRes.status, 0, cliRes.stderr)
  assert.equal(cliRes.stdout, expectedOutput)
})
