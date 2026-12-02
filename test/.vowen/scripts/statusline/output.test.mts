import assert from 'node:assert/strict'
import process from 'node:process'
import { describe, it, mock } from 'node:test'

import { writeStatusline } from '../../../../.vowen/scripts/statusline/output.mts'

describe('statusline/output', () => {
  it('writes plain statusline text when --json flag is absent', t => {
    const savedArgv = [...process.argv]
    const written: string[] = []
    mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
      written.push(String(chunk))
      return true
    })
    t.after(() => {
      process.argv = savedArgv
      mock.restoreAll()
    })

    process.argv = savedArgv.filter(arg => arg !== '--json')
    writeStatusline('opus 40%')

    assert.deepEqual(written, ['opus 40%\n'])
  })

  it('writes JSON object line when --json flag is present', t => {
    const savedArgv = [...process.argv]
    const written: string[] = []
    mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
      written.push(String(chunk))
      return true
    })
    t.after(() => {
      process.argv = savedArgv
      mock.restoreAll()
    })

    process.argv = [...savedArgv, '--json']
    writeStatusline('opus 40%')

    assert.deepEqual(written, ['{"line":"opus 40%"}\n'])
  })
})
