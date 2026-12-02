import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import test from 'node:test'
import { loadManifest } from '../../../.vowen/scripts/external-tools/_shared.mts'
import { parseJsonStrict } from '../../../.vowen/scripts/json/parse.mts'

test('Vowen JSON helpers reject prototype keys and parse ordinary JSON', () => {
  assert.deepEqual(parseJsonStrict<{ ok: boolean }>('{"ok":true}'), {
    ok: true,
  })
  assert.throws(
    () => parseJsonStrict('{"__proto__":{}}'),
    /prototype pollution/,
  )
})

test('manifest updates preserve indentation and CRLF', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vowen-json-'))
  const file = path.join(dir, 'data.json')
  const source = '{\r\n\t"a": 1,\r\n\t"b": 2\r\n}\r\n'
  try {
    await writeFile(file, source)
    const editor = await loadManifest(file)
    editor.update({ a: 3 })
    await editor.save({ sort: false })
    assert.equal(
      await readFile(file, 'utf8'),
      source.replace('"a": 1', '"a": 3'),
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
