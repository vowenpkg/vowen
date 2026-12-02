import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import { loadAtaModule } from '../../../../.vowen/scripts/lib/ata-loader.mts'

test('loadAtaModule loads ata-validator and restores unset ATA_NO_NATIVE', t => {
  const hadPrior = Object.hasOwn(process.env, 'ATA_NO_NATIVE')
  const prior = process.env['ATA_NO_NATIVE']
  t.after(() => {
    if (hadPrior) {
      process.env['ATA_NO_NATIVE'] = prior
    } else {
      delete process.env['ATA_NO_NATIVE']
    }
  })

  delete process.env['ATA_NO_NATIVE']
  const mod = loadAtaModule('ata-validator')
  assert.ok(mod !== null && typeof mod === 'object')
  assert.equal(Object.hasOwn(process.env, 'ATA_NO_NATIVE'), false)
})

test('loadAtaModule loads ata-validator/build and restores prior ATA_NO_NATIVE value', t => {
  const hadPrior = Object.hasOwn(process.env, 'ATA_NO_NATIVE')
  const prior = process.env['ATA_NO_NATIVE']
  t.after(() => {
    if (hadPrior) {
      process.env['ATA_NO_NATIVE'] = prior
    } else {
      delete process.env['ATA_NO_NATIVE']
    }
  })

  process.env['ATA_NO_NATIVE'] = '0'
  const mod = loadAtaModule('ata-validator/build')
  assert.ok(mod !== null && typeof mod === 'object')
  assert.equal(process.env['ATA_NO_NATIVE'], '0')
})
