import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { BrowseTask } from '../../../../../.vowen/scripts/browser/browse/task.mts'
import {
  buildSecurityKeyTriggerExpression,
} from '../../../../../.vowen/scripts/registry/npm/native-login.mts'
import {
  buildSpiferackFetchExpression,
  isNpmEscalationContext,
  parseAccessContextToReadResult,
  readNpmAccountPostureContext,
  readNpmWebContext,
} from '../../../../../.vowen/scripts/registry/npm/web-context.mts'

describe('npm web-context', () => {
  it('builds a spiferack fetch expression targeting the requested pathname', () => {
    const expr = buildSpiferackFetchExpression('/package/@vowen/cli/access')
    assert.ok(expr.includes('x-spiferack'))
    assert.ok(expr.includes('window.__context__'))
  })

  it('parses AccessContext into configured, unconfigured, and reconcile-required states', () => {
    assert.deepEqual(
      parseAccessContextToReadResult({ oidcConnections: [] }),
      { state: 'unconfigured', bindings: [] },
    )

    const liveConn = {
      config_id: '11111111-1111-1111-1111-111111111111',
      deleted: null,
      permissions: ['createStagedPackage', 'manageDistTags'],
      config: {
        repository_owner: 'vowenpkg',
        repository_name: 'vowen',
        workflow: 'publish-vowen.yml',
        environment_name: 'publish-npm',
      },
    }
    const deletedConn = {
      ...liveConn,
      config_id: '22222222-2222-2222-2222-222222222222',
      deleted: '2026-01-01T00:00:00Z',
    }
    const configured = parseAccessContextToReadResult({
      oidcConnections: [deletedConn, liveConn],
    })
    assert.equal(configured?.state, 'configured')
    assert.equal(configured?.current?.repositoryOwner, 'vowenpkg')
    assert.equal(configured?.current?.workflowFilename, 'publish-vowen.yml')

    const multi = parseAccessContextToReadResult({
      oidcConnections: [
        liveConn,
        {
          ...liveConn,
          config_id: '33333333-3333-3333-3333-333333333333',
        },
      ],
    })
    assert.equal(multi?.state, 'reconcile-required')
    assert.equal(multi?.bindings?.length, 2)

    assert.equal(parseAccessContextToReadResult('not-an-object'), undefined)
  })

  it('reads and validates context via a mocked BrowseTask', async () => {
    const fakeTask: BrowseTask = {
      tabId: 1,
      async call<T>() {
        return {
          state: 'ok',
          status: 200,
          context: { oidcConnections: [] },
        } as T
      },
      async close() {},
      async handoff() {
        return { outcome: 'continued' }
      },
      async navigate() {
        return {}
      },
    }
    const res = await readNpmWebContext(
      fakeTask,
      '/package/@vowen/cli/access',
      parseAccessContextToReadResult,
    )
    assert.equal(res.state, 'ok')
    assert.deepEqual(res.context, { state: 'unconfigured', bindings: [] })
  })

  it('redacts sensitive fields and reads account posture via __context__', async () => {
    const fakeTask: BrowseTask = {
      tabId: 2,
      async call<T>() {
        return {
          state: 'ok',
          status: 200,
          context: {
            csrftoken: 'secret-csrf',
            tfaDevices: { mode: 'totp', webauthn: [{ id: 'key-1' }] },
          },
        } as T
      },
      async close() {},
      async handoff() {
        return { outcome: 'continued' }
      },
      async navigate() {
        return {}
      },
    }
    const res = await readNpmAccountPostureContext(fakeTask, 'jdalton')
    assert.equal(res.state, 'ok')
    assert.equal(res.context?.webauthnDeviceCount, 1)
    assert.equal(
      (res.raw as Record<string, unknown>)['csrftoken'],
      '[redacted]',
    )
    assert.ok(buildSecurityKeyTriggerExpression().includes('security'))
  })

  it('detects in-place WebAuthn escalation from __context__', async () => {
    const escalation = {
      action: '/escalate',
      escalateType: 'webauthn',
      publicKeyCredentialRequestOptions: { challenge: 'abc' },
    }
    assert.equal(isNpmEscalationContext(escalation), true)
    assert.equal(parseAccessContextToReadResult(escalation), undefined)

    const fakeTask: BrowseTask = {
      tabId: 3,
      async call<T>() {
        return {
          state: 'ok',
          status: 200,
          context: escalation,
        } as T
      },
      async close() {},
      async handoff() {
        return { outcome: 'continued' }
      },
      async navigate() {
        return {}
      },
    }
    const res = await readNpmWebContext(
      fakeTask,
      '/package/@vowen/cli/access',
      parseAccessContextToReadResult,
    )
    assert.equal(res.state, 'challenge')
  })
})
