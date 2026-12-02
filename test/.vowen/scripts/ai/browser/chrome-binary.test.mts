import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  CHROME_APP_BINARY,
  chromeBinary,
  chromeIsInstalled,
} from '../../../../../.vowen/scripts/ai/browser/chrome-binary.mts'

test('chromeBinary returns env override when set and stock path otherwise', t => {
  const prev = process.env['VOWEN_BROWSER_BINARY']
  t.after(() => {
    if (prev === undefined) {
      delete process.env['VOWEN_BROWSER_BINARY']
    } else {
      process.env['VOWEN_BROWSER_BINARY'] = prev
    }
  })

  assert.equal(
    CHROME_APP_BINARY,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  )
  assert.equal(
    chromeBinary({ VOWEN_BROWSER_BINARY: '/custom/chrome' }),
    '/custom/chrome',
  )
  assert.equal(chromeBinary({ VOWEN_BROWSER_BINARY: '' }), CHROME_APP_BINARY)
  assert.equal(chromeBinary({}), CHROME_APP_BINARY)

  process.env['VOWEN_BROWSER_BINARY'] = '/env/chrome'
  assert.equal(chromeBinary(), '/env/chrome')
  delete process.env['VOWEN_BROWSER_BINARY']
  assert.equal(chromeBinary(), CHROME_APP_BINARY)
})

test('chromeIsInstalled checks explicit binary and default env-resolved binary', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-chrome-bin-'))
  const prev = process.env['VOWEN_BROWSER_BINARY']
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
    if (prev === undefined) {
      delete process.env['VOWEN_BROWSER_BINARY']
    } else {
      process.env['VOWEN_BROWSER_BINARY'] = prev
    }
  })

  const existing = path.join(dir, 'chrome')
  const missing = path.join(dir, 'missing-chrome')
  writeFileSync(existing, '')

  assert.equal(chromeIsInstalled({ binary: existing }), true)
  assert.equal(chromeIsInstalled({ binary: missing }), false)

  process.env['VOWEN_BROWSER_BINARY'] = existing
  assert.equal(chromeIsInstalled(), true)

  process.env['VOWEN_BROWSER_BINARY'] = missing
  assert.equal(chromeIsInstalled(), false)
})
