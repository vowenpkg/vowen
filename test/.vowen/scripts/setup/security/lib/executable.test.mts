import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'

import { whichSync } from '../../../../../../.vowen/scripts/setup/security/lib/executable.mts'

describe('security/lib/executable.mts', () => {
  it('resolves executables on PATH and returns null when absent', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-exec-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const binPath = path.join(dir, 'vowen-sample-tool')
    writeFileSync(binPath, '#!/bin/sh\nexit 0\n', 'utf8')
    chmodSync(binPath, 0o755)

    const found = whichSync('vowen-sample-tool', {
      nothrow: true,
      path: dir,
    })
    assert.equal(found ? realpathSync(found) : null, realpathSync(binPath))

    assert.equal(
      whichSync('vowen-command-that-does-not-exist-b593', { nothrow: true }),
      null,
    )
  })

  it('handles process.env with missing PATH or mixed-case Path keys', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-exec-env-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const binPath = path.join(dir, 'vowen-case-tool')
    writeFileSync(binPath, '#!/bin/sh\nexit 0\n', 'utf8')
    chmodSync(binPath, 0o755)

    const savedEntries = Object.entries(process.env).filter(
      ([key]) => key.toLowerCase() === 'path',
    )
    t.after(() => {
      for (const key of Object.keys(process.env)) {
        if (key.toLowerCase() === 'path') {
          delete process.env[key]
        }
      }
      for (const [key, value] of savedEntries) {
        if (value !== undefined) {
          process.env[key] = value
        }
      }
    })

    // No PATH key in process.env -> falls back to 'PATH'
    for (const key of Object.keys(process.env)) {
      if (key.toLowerCase() === 'path') {
        delete process.env[key]
      }
    }
    const foundNoPathKey = whichSync('vowen-case-tool', {
      nothrow: true,
      path: dir,
    })
    assert.equal(
      foundNoPathKey ? realpathSync(foundNoPathKey) : null,
      realpathSync(binPath),
    )

    // Mixed-case Path key in process.env
    const emptySubdir = path.join(dir, 'empty')
    mkdirSync(emptySubdir, { recursive: true })
    process.env['Path'] = emptySubdir
    const foundWithPathCase = whichSync('vowen-case-tool', {
      nothrow: true,
      path: dir,
    })
    assert.equal(
      foundWithPathCase ? realpathSync(foundWithPathCase) : null,
      realpathSync(binPath),
    )
  })
})
