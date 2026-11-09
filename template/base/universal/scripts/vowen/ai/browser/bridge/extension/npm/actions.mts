import { isPlainObject } from '../../../../../objects/plain-object.mts'
import { extensionChrome } from '../chrome.mts'
import {
  confirmTrustedPublisherDelete,
  deleteTrustedPublisherRow,
  fillTrustedPublisherForm,
  inspectTrustedPublisherRows,
  prepareTrustedPublisherForm,
  readTrustedPublisherPage,
  saveTrustedPublisherForm,
  TRUSTED_PUBLISHER_ROW_ID_CONTRACT,
} from './trusted-publisher-dom.mts'
import { changeTrustedPublisherDistTagPermission } from './trusted-publisher-form-dom.mts'
import { ownedTab } from '../state.mts'
import { npmIdentityHasOrganization, readNpmIdentity } from './identity.mts'
import { npmFillLoginCredential as fillLoginCredential } from './login-credential.mts'
import type { BrowserBridgeInput, BrowserBridgeSession } from '../types.mts'
import type { TrustedPublisherPermissionBinding } from '../../protocol/contract.mts'

export { prepareTrustedPublisherForm } from './trusted-publisher-dom.mts'

export async function npmFillLoginCredential(
  session: BrowserBridgeSession,
  input: Record<string, unknown>,
) {
  return fillLoginCredential(session, input)
}

export async function npmPrepareCliGrant(session: BrowserBridgeSession) {
  await ownedTab(session)
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    target: { tabId: session.tabId },
    func: () => {
      const visible = (element: Element) =>
        Boolean(element && element.getClientRects().length)
      const controls = [
        ...document.querySelectorAll<HTMLElement>('button,input,label'),
      ].filter(visible)
      const cooldown = document.querySelector<HTMLInputElement>(
        'input[type="checkbox"][id="cooldownOptin_didOptForCooldown"], input[type="checkbox"][name="didOptForCooldown"]',
      )
      if (cooldown && !cooldown.checked) {
        cooldown.click()
      }
      // Match only the three forward-action labels, with an optional sign-in space.
      const safeForwardControl = /^(?:authorize|continue|sign ?in)$/i
      const advance = controls.find(element =>
        safeForwardControl.test(
          `${element.textContent || ''} ${'value' in element ? element.value : ''}`.trim(),
        ),
      )
      advance?.click()
      return {
        __proto__: null,
        advanced: Boolean(advance),
        cooldownSelected: Boolean(cooldown?.checked),
      }
    },
  })
  return {
    __proto__: null,
    advanced: Boolean(result?.advanced),
    cooldownSelected: Boolean(result?.cooldownSelected),
  }
}

export async function npmVerifyAuth(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  await ownedTab(session)
  const identity = await readNpmIdentity(extensionChrome, session.tabId, {
    expectedAccount: input.account,
  })
  if (!identity) {
    return { __proto__: null, state: 'unauthenticated', verified: false }
  }
  if (input.org && !npmIdentityHasOrganization(identity, input.org)) {
    return {
      __proto__: null,
      state: 'unverified',
      verified: false,
      identityVerified: true,
      organizationVerified: false,
    }
  }
  return {
    __proto__: null,
    state: 'verified',
    verified: true,
    identityVerified: true,
    organizationVerified: Boolean(input.org),
  }
}

async function readTrustedPublisher(session: BrowserBridgeSession) {
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    args: [TRUSTED_PUBLISHER_ROW_ID_CONTRACT],
    target: { tabId: session.tabId },
    func: readTrustedPublisherPage,
  })
  return result
}

async function inspectTrustedPublisherPage(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    args: [input.desired, input.previous, TRUSTED_PUBLISHER_ROW_ID_CONTRACT],
    target: { tabId: session.tabId },
    func: inspectTrustedPublisherRows,
  })
  return result
}

async function assertTrustedPublisherResource(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  await ownedTab(session)
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    args: [input.packageName],
    target: { tabId: session.tabId },
    func: packageName => {
      const match = /^\/package\/(.+)\/access\/?$/u.exec(location.pathname)
      if (location.origin !== 'https://www.npmjs.com' || !match) {
        return false
      }
      try {
        return decodeURIComponent(match[1]!) === packageName
      } catch {
        return false
      }
    },
  })
  if (!result) {
    throw new Error('TRUSTED_PUBLISHER_RESOURCE_CHANGED')
  }
}

function incompleteTrustedPublisherResult(
  state: string,
  options?: { mutated?: boolean | undefined } | undefined,
) {
  const opts = { __proto__: null, ...options } as typeof options
  return { __proto__: null, mutated: opts?.mutated, state }
}

async function waitForTrustedPublisherRows(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
  previousCount: number,
) {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    await ownedTab(session)
    const page = await readTrustedPublisher(session)
    if (page?.state === 'challenge') {
      return { __proto__: null, state: 'challenge' }
    }
    await assertTrustedPublisherResource(session, input)
    const rows = await inspectTrustedPublisherPage(session, input)
    if (
      rows?.desiredCount === 1 &&
      rows.previousCount === previousCount &&
      rows.unexpectedCount === 0 &&
      rows.rowCount === 1 + previousCount
    ) {
      return { __proto__: null, rows, state: 'verified' }
    }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  return { __proto__: null, state: 'unknown' }
}

// eslint-disable-next-line complexity -- publisher reconciliation
export async function npmTrustedPublisherAction(
  session: BrowserBridgeSession,
  action: string,
  input: BrowserBridgeInput,
) {
  await assertTrustedPublisherResource(session, input)
  if (action === 'npm.trusted-publisher.read') {
    return Object.assign(
      { __proto__: null },
      await readTrustedPublisher(session),
    )
  }
  if (action === 'npm.trusted-publisher.permissions') {
    return npmTrustedPublisherPermissions(session, input)
  }
  let rows = await inspectTrustedPublisherPage(session, input)
  if (
    !rows ||
    rows.desiredCount > 1 ||
    rows.previousCount > 1 ||
    rows.unexpectedCount !== 0 ||
    rows.rowCount !== rows.desiredCount + rows.previousCount ||
    (rows.desiredCount === 0 && (!input.previous || rows.previousCount !== 1))
  ) {
    return { __proto__: null, state: 'unknown' }
  }
  let mutated = false
  if (rows?.desiredCount !== 1) {
    let prepared = 'form-missing'
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const {
        0: { result },
      } = await extensionChrome.scripting.executeScript({
        args: [{ createNew: true }, TRUSTED_PUBLISHER_ROW_ID_CONTRACT],
        target: { tabId: session.tabId },
        func: prepareTrustedPublisherForm,
      })
      prepared = result?.state || 'form-missing'
      if (prepared === 'ready') {
        break
      }
      if (
        !['add-selected', 'edit-selected', 'provider-selected'].includes(
          prepared,
        )
      ) {
        return incompleteTrustedPublisherResult('unknown', { mutated })
      }
      await new Promise(resolve => setTimeout(resolve, 0))
    }
    if (prepared !== 'ready') {
      return incompleteTrustedPublisherResult('unknown', { mutated })
    }
    const {
      0: { result: filled },
    } = await extensionChrome.scripting.executeScript({
      args: [input.desired],
      target: { tabId: session.tabId },
      func: fillTrustedPublisherForm,
    })
    if (filled?.state !== 'filled') {
      return incompleteTrustedPublisherResult('unknown', { mutated })
    }
    await new Promise(resolve => setTimeout(resolve, 0))
    await assertTrustedPublisherResource(session, input)
    const {
      0: { result: saved },
    } = await extensionChrome.scripting.executeScript({
      args: [input.desired],
      target: { tabId: session.tabId },
      func: saveTrustedPublisherForm,
    })
    if (saved?.state !== 'saving') {
      return incompleteTrustedPublisherResult('unknown', { mutated })
    }
    mutated = true
    const persisted = await waitForTrustedPublisherRows(
      session,
      input,
      rows.previousCount,
    )
    if (persisted.state === 'challenge') {
      return incompleteTrustedPublisherResult('challenge', { mutated })
    }
    if (persisted.state !== 'verified' || !persisted.rows) {
      return incompleteTrustedPublisherResult('unknown', { mutated })
    }
    rows = persisted.rows
  }
  if (input.previous && rows?.previousCount === 1) {
    await assertTrustedPublisherResource(session, input)
    const {
      0: { result: selected },
    } = await extensionChrome.scripting.executeScript({
      args: [input.previous, TRUSTED_PUBLISHER_ROW_ID_CONTRACT],
      target: { tabId: session.tabId },
      func: deleteTrustedPublisherRow,
    })
    if (selected?.state !== 'delete-selected') {
      return incompleteTrustedPublisherResult('unknown', { mutated })
    }
    mutated = true
    await new Promise(resolve => setTimeout(resolve, 0))
    await ownedTab(session)
    const page = await readTrustedPublisher(session)
    if (page?.state === 'challenge') {
      return incompleteTrustedPublisherResult('challenge', { mutated })
    }
    await assertTrustedPublisherResource(session, input)
    const {
      0: { result: deleted },
    } = await extensionChrome.scripting.executeScript({
      target: { tabId: session.tabId },
      func: confirmTrustedPublisherDelete,
    })
    if (
      deleted?.state !== 'deleting' &&
      deleted?.state !== 'delete-confirmation-missing'
    ) {
      return incompleteTrustedPublisherResult('unknown', { mutated })
    }
    const persisted = await waitForTrustedPublisherRows(session, input, 0)
    if (persisted.state === 'challenge') {
      return incompleteTrustedPublisherResult('challenge', { mutated: true })
    }
    if (persisted.state !== 'verified') {
      return incompleteTrustedPublisherResult('unknown', { mutated: true })
    }
  }
  return { __proto__: null, state: 'verified', verified: true }
}

async function npmTrustedPublisherPermissions(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  const expected = input.expected
  if (!expected || expected.provider !== 'github') {
    return permissionBlocked('incomplete-observation')
  }
  return applyTrustedPublisherPermissions(session, expected)
}

async function applyTrustedPublisherPermissions(
  session: BrowserBridgeSession,
  expected: TrustedPublisherPermissionBinding,
) {
  const page = await readTrustedPublisher(session)
  if (page?.state === 'challenge' || page?.state === 'signed-out') {
    return permissionChallenge('authentication-required')
  }
  const observedRows = trustedPublisherPermissionRows(page)
  if (!observedRows) {
    return permissionBlocked('missing-browser-metadata')
  }
  const selected = observedRows.filter(row => row.id === expected.id)
  const current = selected.length === 1 ? selected[0] : undefined
  if (!current || !permissionBindingMatches(current, expected)) {
    return permissionBlocked('observation-changed')
  }
  if (current.permissions.includes('manageDistTags')) {
    return {
      __proto__: null,
      state: 'verified',
      verified: true,
      mutated: false,
      current,
    }
  }
  if (!trustedPublisherPermissionsAreKnown(current.permissions)) {
    return permissionBlocked('unknown-permission')
  }
  const prepared = await prepareTrustedPublisherPermissionEdit(
    session,
    expected,
  )
  if (prepared !== 'edit-selected') {
    return permissionBlocked(prepared)
  }
  const saveResult = await saveTrustedPublisherPermissionEdit(session, expected)
  if (saveResult !== 'saving') {
    if (saveResult === 'challenge') {
      return permissionChallenge('challenge-before-save')
    }
    return saveResult === 'response-lost'
      ? permissionUnknown('save-response-lost')
      : permissionBlocked(saveResult)
  }

  return waitForTrustedPublisherPermissionReadback(
    session,
    expected,
    observedRows,
  )
}

function permissionBlocked(reason: string) {
  return {
    __proto__: null,
    state: 'blocked',
    verified: false,
    mutated: false,
    reason,
  }
}

function permissionUnknown(reason: string) {
  return {
    __proto__: null,
    state: 'unknown',
    verified: false,
    mutated: true,
    reason,
  }
}

function permissionChallenge(
  reason: string,
  options: { mutated?: boolean | undefined } = {},
) {
  return {
    __proto__: null,
    state: 'challenge',
    verified: false,
    mutated: options.mutated ?? false,
    reason,
  }
}

function trustedPublisherPermissionRows(
  page: Awaited<ReturnType<typeof readTrustedPublisher>>,
): TrustedPublisherPermissionBinding[] | undefined {
  const values: unknown[] = Array.isArray(page?.bindings)
    ? page.bindings
    : page?.current
      ? [page.current]
      : []
  if (values.some(row => !isObservedPermissionBinding(row))) {
    return undefined
  }
  return values.filter(isObservedPermissionBinding)
}

function permissionBindingMatches(
  actual: TrustedPublisherPermissionBinding,
  expected: TrustedPublisherPermissionBinding,
): boolean {
  return (
    actual.id === expected.id &&
    actual.provider === expected.provider &&
    actual.repositoryOwner === expected.repositoryOwner &&
    actual.repositoryName === expected.repositoryName &&
    actual.workflowFilename === expected.workflowFilename &&
    actual.environmentName === expected.environmentName &&
    JSON.stringify([...actual.permissions].toSorted()) ===
      JSON.stringify([...expected.permissions].toSorted())
  )
}

function trustedPublisherPermissionsAreKnown(
  permissions: readonly string[],
): boolean {
  const known = new Set([
    'createPackage',
    'createStagedPackage',
    'manageDistTags',
  ])
  return permissions.every(permission => known.has(permission))
}

async function prepareTrustedPublisherPermissionEdit(
  session: BrowserBridgeSession,
  expected: TrustedPublisherPermissionBinding,
): Promise<string> {
  try {
    const {
      0: { result },
    } = await extensionChrome.scripting.executeScript({
      args: [
        { createNew: false, editId: expected.id },
        TRUSTED_PUBLISHER_ROW_ID_CONTRACT,
      ],
      target: { tabId: session.tabId },
      func: prepareTrustedPublisherForm,
    })
    return result?.state === 'edit-selected'
      ? 'edit-selected'
      : result?.state || 'edit-failed'
  } catch {
    return 'edit-failed'
  }
}

async function saveTrustedPublisherPermissionEdit(
  session: BrowserBridgeSession,
  expected: TrustedPublisherPermissionBinding,
): Promise<string> {
  const deadline = Date.now() + 10_000
  let state = 'form-missing'
  while (Date.now() < deadline) {
    let page: Awaited<ReturnType<typeof readTrustedPublisher>>
    try {
      page = await readTrustedPublisher(session)
    } catch {
      return 'inspection-failed'
    }
    if (page?.state === 'challenge' || page?.state === 'signed-out') {
      return 'challenge'
    }
    try {
      const execution = await extensionChrome.scripting.executeScript({
        args: [expected],
        target: { tabId: session.tabId },
        func: changeTrustedPublisherDistTagPermission,
      })
      state = execution[0]?.result?.state || 'form-missing'
    } catch {
      return 'response-lost'
    }
    if (state !== 'form-missing') {
      return state
    }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  return state
}

async function waitForTrustedPublisherPermissionReadback(
  session: BrowserBridgeSession,
  expected: TrustedPublisherPermissionBinding,
  before: readonly TrustedPublisherPermissionBinding[],
) {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    let page: Awaited<ReturnType<typeof readTrustedPublisher>>
    try {
      page = await readTrustedPublisher(session)
    } catch {
      return permissionUnknown('readback-failed')
    }
    if (page?.state === 'challenge' || page?.state === 'signed-out') {
      return permissionChallenge('authentication-required-after-save', {
        mutated: true,
      })
    }
    const after = trustedPublisherPermissionRows(page)
    if (
      after &&
      trustedPublisherPermissionReadbackMatches(after, before, expected)
    ) {
      const current = after.find(row => row.id === expected.id)
      if (!current) {
        return permissionUnknown('readback-row-missing')
      }
      return {
        __proto__: null,
        state: 'verified',
        verified: true,
        mutated: true,
        current,
      }
    }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  return permissionUnknown('readback-mismatch')
}

function trustedPublisherPermissionReadbackMatches(
  after: readonly TrustedPublisherPermissionBinding[],
  before: readonly TrustedPublisherPermissionBinding[],
  expected: TrustedPublisherPermissionBinding,
): boolean {
  const current = after.filter(row => row.id === expected.id)
  const target = current.length === 1 ? current[0] : undefined
  const targetMatches =
    target !== undefined &&
    target.provider === expected.provider &&
    target.repositoryOwner === expected.repositoryOwner &&
    target.repositoryName === expected.repositoryName &&
    target.workflowFilename === expected.workflowFilename &&
    target.environmentName === expected.environmentName &&
    JSON.stringify([...target.permissions].toSorted()) ===
      JSON.stringify([...expected.permissions, 'manageDistTags'].toSorted())
  const beforeOthers = before
    .filter(row => row.id !== expected.id)
    .map(row => JSON.stringify(row))
    .toSorted()
  const afterOthers = after
    .filter(row => row.id !== expected.id)
    .map(row => JSON.stringify(row))
    .toSorted()
  return (
    targetMatches &&
    after.length === before.length &&
    JSON.stringify(beforeOthers) === JSON.stringify(afterOthers)
  )
}

function isObservedPermissionBinding(
  value: unknown,
): value is TrustedPublisherPermissionBinding {
  if (!isPlainObject(value)) {
    return false
  }
  const stringKeys = [
    'environmentName',
    'id',
    'repositoryName',
    'repositoryOwner',
    'workflowFilename',
  ] as const
  return (
    stringKeys.every(key => typeof value[key] === 'string') &&
    value['provider'] === 'github' &&
    Array.isArray(value['permissions']) &&
    value['permissions'].every(permission => typeof permission === 'string')
  )
}

export async function npmApprovalCooldown(session: BrowserBridgeSession) {
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    target: { tabId: session.tabId },
    func: () => {
      if (location.origin !== 'https://www.npmjs.com') {
        return { __proto__: null, selected: false }
      }
      const checkbox = document.querySelector(
        'input[type="checkbox"][id="cooldownOptin_didOptForCooldown"], input[type="checkbox"][name="didOptForCooldown"]',
      )
      if (!(checkbox instanceof HTMLInputElement)) {
        return { __proto__: null, selected: false }
      }
      if (!checkbox.checked) {
        checkbox.click()
      }
      return { __proto__: null, selected: checkbox.checked }
    },
  })
  return result
}
