import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  DEFAULT_FAIL_TEXT,
  installExitCode,
  READY_TEXT,
  statusText,
  summaryLines,
} from '../../../../../../.vowen/scripts/setup/security/lib/install-summary.mts'

describe('install-summary.mts', () => {
  it('statusText formats ready, default FAILED, and custom failText', () => {
    assert.equal(statusText({ label: 'Zizmor', ok: true }), READY_TEXT)
    assert.equal(
      statusText({ failText: 'IGNORED', label: 'Zizmor', ok: true }),
      READY_TEXT,
    )
    assert.equal(statusText({ label: 'Zizmor', ok: false }), DEFAULT_FAIL_TEXT)
    assert.equal(
      statusText({ failText: 'NOT AVAILABLE', label: 'OpenGrep', ok: false }),
      'NOT AVAILABLE',
    )
  })

  it('summaryLines sorts by label and aligns columns to widest label', () => {
    assert.deepEqual(summaryLines([]), [])

    assert.deepEqual(
      summaryLines([
        { label: 'Zizmor', ok: true },
        { label: 'AgentShield', ok: false },
        { failText: 'NOT AVAILABLE', label: 'uv', ok: false },
      ]),
      [
        'AgentShield: FAILED',
        'Zizmor:      ready',
        'uv:          NOT AVAILABLE',
      ],
    )
  })

  it('installExitCode returns 0 when empty or all ok, and 1 when any failed', () => {
    assert.equal(installExitCode([]), 0)
    assert.equal(
      installExitCode([
        { label: 'AgentShield', ok: true },
        { label: 'Zizmor', ok: true },
      ]),
      0,
    )
    assert.equal(
      installExitCode([
        { label: 'AgentShield', ok: true },
        { failText: 'NOT AVAILABLE', label: 'uv', ok: false },
      ]),
      1,
    )
  })
})
