import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, before, mock } from 'node:test'

let tempCwd = ''

before(() => {
  tempCwd = mkdtempSync(path.join(os.tmpdir(), 'release-checksum-cache-test-'))
  mock.method(process, 'cwd', () => tempCwd)
})

after(() => {
  mock.restoreAll()
  if (tempCwd) {
    rmSync(tempCwd, { force: true, recursive: true })
  }
})

await import('../../../../../../../.vowen/scripts/build/infra/lib/release-checksums/cache.test.mts')
