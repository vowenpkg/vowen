import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { parseResourceDescriptorEvidence } from '../../../../.vowen/scripts/process/resource-descriptors.mts'

describe('parseResourceDescriptorEvidence', () => {
  it('returns empty maps for empty or preamble-only output', () => {
    const result = parseResourceDescriptorEvidence(
      ['fcwd', 'tDIR', 'n/ignored', 'p10', 'tREG', 'n/still-no-fd'].join('\n'),
    )
    assert.equal(result.cwds.size, 0)
    assert.equal(result.descriptors.size, 0)
  })

  it('detects disconnected stdio, cwds, open files, and alternate transports', () => {
    const lsofOut = [
      'p101',
      'fcwd',
      'tDIR',
      'n/work/repo',
      'f0',
      'tCHR',
      'n/dev/null',
      'f1',
      'tCHR',
      'n/dev/null',
      'f2',
      'tCHR',
      'n/dev/null',
      'f3r',
      'tREG',
      'n/tmp/log.txt',
      'f4u',
      'tKQUEUE',
      'nkqueue',
      'ftxt',
      'tREG',
      'n/bin/node',
      'p102',
      'f0',
      'tUNIX',
      'n->(none)',
      'f1',
      'tCHR',
      'n/dev/null',
      'f2',
      'tCHR',
      'n/dev/pts/0',
      'f5w',
      'tIPv4',
      'n127.0.0.1:8080',
      'p103',
      'f0',
      'tPIPE',
      'npipe',
      'f1',
      'tREG',
      'n/tmp/out',
      'f2',
      'tCHR',
      'n/dev/null',
      'f6',
      'p104',
      'fcwd',
      'tDIR',
      'n/other',
      'f0',
      'tUNIX',
      'n->0x1234',
      'f3',
      'tREG',
      'n/tmp/file',
    ].join('\r\n')

    const { cwds, descriptors } = parseResourceDescriptorEvidence(lsofOut)

    assert.equal(cwds.get(101), '/work/repo')
    assert.equal(cwds.get(102), undefined)
    assert.equal(cwds.get(104), '/other')

    assert.deepEqual(descriptors.get(101), {
      alternateTransportDisconnected: true,
      input: 'disconnected',
      ok: true,
      openFileCount: 5,
      outputDisconnected: true,
    })

    assert.deepEqual(descriptors.get(102), {
      alternateTransportDisconnected: false,
      input: 'disconnected',
      ok: true,
      openFileCount: 4,
      outputDisconnected: false,
    })

    assert.deepEqual(descriptors.get(103), {
      alternateTransportDisconnected: false,
      input: 'unknown',
      ok: true,
      openFileCount: 4,
      outputDisconnected: false,
    })

    assert.deepEqual(descriptors.get(104), {
      alternateTransportDisconnected: false,
      input: 'unknown',
      ok: false,
      openFileCount: 2,
      outputDisconnected: false,
    })
  })
})
