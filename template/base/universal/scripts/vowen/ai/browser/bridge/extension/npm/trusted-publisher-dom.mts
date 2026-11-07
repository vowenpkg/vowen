import type { BrowserBridgeInput } from '../types.mts'

export {
  confirmTrustedPublisherDelete,
  fillTrustedPublisherForm,
  saveTrustedPublisherForm,
} from './trusted-publisher-form-dom.mts'

export const TRUSTED_PUBLISHER_ROW_ID_CONTRACT = {
  environmentSuffix: '-envName',
  repositoryPrefix: 'github-',
  repositorySelector: '[id$="-repoInfo"]',
  repositorySuffix: '-repoInfo',
  workflowSuffix: '-workflowName',
} as const

// eslint-disable-next-line complexity -- injected DOM state machine
export function readTrustedPublisherPage(
  rowIds: typeof TRUSTED_PUBLISHER_ROW_ID_CONTRACT,
) {
  const body = document.body?.innerText || ''
  const pathname = globalThis.location?.pathname || ''
  const visible = (element: Element) => element.getClientRects().length > 0
  const otpInputs = [
    ...document.querySelectorAll<HTMLInputElement>(
      'input[autocomplete="one-time-code"],input[name*="otp" i],input[name*="code" i],input[aria-label*="one-time" i]',
    ),
  ].filter(
    input =>
      input instanceof HTMLInputElement &&
      Boolean(input.form) &&
      visible(input),
  )
  if (
    pathname.startsWith('/escalate') ||
    otpInputs.length === 1 ||
    /verify you are human|checking your browser|cloudflare|captcha|security check/i.test(
      body,
    )
  ) {
    return { __proto__: null, state: 'challenge' }
  }
  if (/sign in to npm/i.test(body)) {
    return { __proto__: null, state: 'signed-out' }
  }
  const pageField = (name: string) =>
    document.querySelector<HTMLInputElement>(`[name="${name}"]`)
  const repositoryOwner = pageField('repositoryOwner')
  if (!repositoryOwner) {
    const repositories = [
      ...document.querySelectorAll<HTMLElement>(rowIds.repositorySelector),
    ]
    // eslint-disable-next-line complexity -- publisher row parser
    const readRow = (repository: HTMLElement) => {
      const repositoryId = repository.id
      let connectionId = ''
      let environmentId = ''
      let workflowId = ''
      if (
        repositoryId.startsWith(rowIds.repositoryPrefix) &&
        repositoryId.endsWith(rowIds.repositorySuffix)
      ) {
        connectionId = repositoryId.slice(
          rowIds.repositoryPrefix.length,
          -rowIds.repositorySuffix.length,
        )
        if (
          !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(connectionId)
        ) {
          return undefined
        }
        environmentId = `${rowIds.repositoryPrefix}${connectionId}${rowIds.environmentSuffix}`
        workflowId = `${rowIds.repositoryPrefix}${connectionId}${rowIds.workflowSuffix}`
      }
      const scope = repository.parentElement
      const environment = scope?.querySelector<HTMLElement>(
        `[id="${environmentId}"]`,
      )
      const workflow = scope?.querySelector<HTMLElement>(`[id="${workflowId}"]`)
      const permissionLabels = [
        ...(scope?.querySelectorAll<HTMLElement>('span') || []),
      ].filter(element =>
        /^Permissions\s*:$/i.test((element.textContent || '').trim()),
      )
      const permissionLabel = permissionLabels[0]
      const permissionContainer = permissionLabel?.parentElement
      const permissionParts: string[] = []
      if (permissionLabel) {
        for (
          let part = permissionLabel.nextElementSibling;
          part;
          part = part.nextElementSibling
        ) {
          permissionParts.push((part.textContent || '').trim())
        }
      }
      const permissionText = permissionParts.join(' ')
      const unknownPermissionText = permissionText
        .replace(/\bPermissions\s*:/gi, '')
        .replace(/\bnpm\s+stage\s+publish\b/gi, '')
        .replace(/\bnpm\s+publish\b/gi, '')
        .replace(/\bnpm\s+dist-tag\b/gi, '')
        .replace(/[\s,;·•|]+/g, '')
      if (
        !environmentId ||
        !workflowId ||
        !scope ||
        scope === document.body ||
        scope.querySelectorAll(rowIds.repositorySelector).length !== 1 ||
        scope.querySelectorAll(`[id="${environmentId}"]`).length !== 1 ||
        scope.querySelectorAll(`[id="${workflowId}"]`).length !== 1 ||
        !environment ||
        !workflow ||
        permissionLabels.length !== 1 ||
        !permissionContainer ||
        unknownPermissionText.length !== 0
      ) {
        return undefined
      }
      const repo = (repository.textContent || '').trim()
      const slash = repo.indexOf('/')
      return {
        __proto__: null,
        id: connectionId,
        provider: 'github',
        permissions: [
          ...(/\bnpm publish\b/i.test(permissionText) ? ['createPackage'] : []),
          ...(/\bnpm stage publish\b/i.test(permissionText)
            ? ['createStagedPackage']
            : []),
          ...(/\bnpm dist-tag\b/i.test(permissionText)
            ? ['manageDistTags']
            : []),
        ],
        allowManageDistTags: /\bnpm dist-tag\b/i.test(permissionText),
        allowNpmPublish: /\bnpm publish\b/i.test(permissionText),
        environmentName: (environment.textContent || '').trim(),
        repositoryName: slash === -1 ? '' : repo.slice(slash + 1),
        repositoryOwner: slash === -1 ? repo : repo.slice(0, slash),
        workflowFilename: (workflow.textContent || '').trim(),
      }
    }
    const bindings = repositories.map(readRow)
    if (bindings.some(binding => !binding)) {
      return { __proto__: null, state: 'unknown' }
    }
    if (repositories.length > 1) {
      return {
        __proto__: null,
        bindings,
        state: 'reconcile-required',
      }
    }
    if (repositories.length === 1) {
      return {
        __proto__: null,
        current: bindings[0],
        state: 'configured',
      }
    }
    return { __proto__: null, state: 'unknown' }
  }
  const form = repositoryOwner.form
  if (!form) {
    return { __proto__: null, state: 'unknown' }
  }
  const field = (name: string) =>
    form.querySelector<HTMLInputElement>(`[name="${name}"]`)
  const directPublish = form.querySelector<HTMLInputElement>(
    '#oidc-allow-publish',
  )
  const manageDistTags = form.querySelector<HTMLInputElement>(
    '#oidc-allow-manage-dist-tags',
  )
  if (!directPublish || !manageDistTags) {
    return { __proto__: null, state: 'unknown' }
  }
  return {
    __proto__: null,
    current: {
      __proto__: null,
      allowManageDistTags: manageDistTags.checked,
      allowNpmPublish: directPublish.checked,
      environmentName: field('githubEnvironmentName')?.value || '',
      repositoryName: field('repositoryName')?.value || '',
      repositoryOwner: repositoryOwner.value || '',
      workflowFilename: field('workflowName')?.value || '',
    },
    state: 'configured',
  }
}

export function inspectTrustedPublisherRows(
  desired: BrowserBridgeInput['desired'],
  previous: BrowserBridgeInput['previous'] | undefined,
  rowIds: typeof TRUSTED_PUBLISHER_ROW_ID_CONTRACT,
) {
  const rows = [
    ...document.querySelectorAll<HTMLElement>(rowIds.repositorySelector),
  ]
  // eslint-disable-next-line complexity -- publisher row matcher
  const matches = (
    repository: HTMLElement,
    binding: BrowserBridgeInput['desired'],
    config: { stagePublishRequired: boolean },
  ) => {
    const repositoryId = repository.id
    let environmentId = ''
    let workflowId = ''
    if (
      repositoryId.startsWith(rowIds.repositoryPrefix) &&
      repositoryId.endsWith(rowIds.repositorySuffix)
    ) {
      const connectionId = repositoryId.slice(
        rowIds.repositoryPrefix.length,
        -rowIds.repositorySuffix.length,
      )
      if (
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(connectionId)
      ) {
        return false
      }
      environmentId = `${rowIds.repositoryPrefix}${connectionId}${rowIds.environmentSuffix}`
      workflowId = `${rowIds.repositoryPrefix}${connectionId}${rowIds.workflowSuffix}`
    }
    const scope = repository.parentElement
    const environment = scope?.querySelector<HTMLElement>(
      `[id="${environmentId}"]`,
    )
    const workflow = scope?.querySelector<HTMLElement>(`[id="${workflowId}"]`)
    const permissionParts = [
      ...(scope?.querySelectorAll<HTMLElement>('span') || []),
    ].map(element => (element.textContent || '').trim())
    const permissionText = permissionParts.join(' ')
    if (
      !environmentId ||
      !workflowId ||
      !scope ||
      scope === document.body ||
      scope.querySelectorAll(rowIds.repositorySelector).length !== 1 ||
      scope.querySelectorAll(`[id="${environmentId}"]`).length !== 1 ||
      scope.querySelectorAll(`[id="${workflowId}"]`).length !== 1 ||
      !environment ||
      !workflow ||
      permissionParts.filter(part => /^Permissions\s*:$/i.test(part)).length !==
        1
    ) {
      return false
    }
    const repo = (repository.textContent || '').trim()
    return (
      repo === `${binding.repositoryOwner}/${binding.repositoryName}` &&
      (workflow.textContent || '').trim() === binding.workflowFilename &&
      (environment.textContent || '').trim() === binding.environmentName &&
      /\bnpm dist-tag\b/i.test(permissionText) ===
        binding.allowManageDistTags &&
      /\bnpm publish\b/i.test(permissionText) === binding.allowNpmPublish &&
      (!config.stagePublishRequired ||
        /\bnpm stage publish\b/i.test(permissionText))
    )
  }
  const desiredRows = rows.filter(row =>
    matches(row, desired, { stagePublishRequired: true }),
  )
  const previousRows = previous
    ? rows.filter(row =>
        matches(row, previous, { stagePublishRequired: false }),
      )
    : []
  const recognized = new Set([...desiredRows, ...previousRows])
  return {
    __proto__: null,
    desiredCount: desiredRows.length,
    previousCount: previousRows.length,
    rowCount: rows.length,
    unexpectedCount: rows.filter(row => !recognized.has(row)).length,
  }
}

// eslint-disable-next-line complexity -- injected DOM state machine
export function prepareTrustedPublisherForm(
  config: { createNew: boolean; editId?: string | undefined },
  rowIds: typeof TRUSTED_PUBLISHER_ROW_ID_CONTRACT,
) {
  const { createNew } = config
  const visible = (element: Element) => element.getClientRects().length > 0
  const field = (name: string) =>
    document.querySelector<HTMLInputElement>(`[name="${name}"]`)
  const repositoryOwner = field('repositoryOwner')
  const repositoryForm = repositoryOwner?.form
  const visibleForm = Boolean(
    repositoryOwner &&
    repositoryForm &&
    visible(repositoryOwner) &&
    visible(repositoryForm),
  )
  if (
    visibleForm &&
    repositoryOwner &&
    (config.editId === undefined ||
      document.documentElement.dataset['socketTrustedPublisherEditId'] ===
        config.editId) &&
    document.querySelector<HTMLInputElement>('#oidc-allow-publish') &&
    document.querySelector<HTMLInputElement>('#oidc-allow-manage-dist-tags')
  ) {
    return { __proto__: null, state: 'ready' }
  }
  if (visibleForm) {
    return { __proto__: null, state: 'field-missing' }
  }
  const buttonName = (button: HTMLButtonElement) =>
    (button.getAttribute('aria-label') || button.textContent || '')
      .trim()
      .replace(/\s+/g, ' ')
  if (!createNew) {
    const allRepositories = [
      ...document.querySelectorAll<HTMLElement>(rowIds.repositorySelector),
    ]
    const repositories = config.editId
      ? allRepositories.filter(
          repository =>
            repository.id ===
            `${rowIds.repositoryPrefix}${config.editId}${rowIds.repositorySuffix}`,
        )
      : allRepositories
    if (repositories.length !== 1) {
      return {
        __proto__: null,
        state: repositories.length === 0 ? 'edit-missing' : 'edit-ambiguous',
      }
    }
    const repository = repositories[0]!
    const repositoryId = repository.id
    let connectionId = ''
    let environmentId = ''
    let workflowId = ''
    if (
      repositoryId.startsWith(rowIds.repositoryPrefix) &&
      repositoryId.endsWith(rowIds.repositorySuffix)
    ) {
      connectionId = repositoryId.slice(
        rowIds.repositoryPrefix.length,
        -rowIds.repositorySuffix.length,
      )
      if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(connectionId)) {
        environmentId = `${rowIds.repositoryPrefix}${connectionId}${rowIds.environmentSuffix}`
        workflowId = `${rowIds.repositoryPrefix}${connectionId}${rowIds.workflowSuffix}`
      }
    }
    const summary = repository.parentElement
    const wrapper = summary?.parentElement
    const permissionLabels = [
      ...(summary?.querySelectorAll<HTMLElement>('span') || []),
    ].filter(element =>
      /^Permissions\s*:$/i.test((element.textContent || '').trim()),
    )
    if (
      !environmentId ||
      !workflowId ||
      !summary ||
      !wrapper ||
      wrapper === document.body ||
      summary.querySelectorAll(rowIds.repositorySelector).length !== 1 ||
      summary.querySelectorAll(`[id="${environmentId}"]`).length !== 1 ||
      summary.querySelectorAll(`[id="${workflowId}"]`).length !== 1 ||
      !summary.querySelector(`[id="${environmentId}"]`) ||
      !summary.querySelector(`[id="${workflowId}"]`) ||
      permissionLabels.length !== 1
    ) {
      return { __proto__: null, state: 'edit-missing' }
    }
    if (config.editId !== undefined && connectionId !== config.editId) {
      return { __proto__: null, state: 'edit-id-mismatch' }
    }
    const edits = [...wrapper.querySelectorAll<HTMLButtonElement>('button')]
      .filter(visible)
      .filter(button => buttonName(button) === 'Edit')
      .filter(button => {
        const tokens = (button.getAttribute('aria-describedby') || '')
          .trim()
          .split(/\s+/)
        return (
          tokens.length === 2 &&
          new Set(tokens).size === 2 &&
          tokens.includes(repositoryId) &&
          tokens.includes(workflowId)
        )
      })
    if (edits.length !== 1) {
      return {
        __proto__: null,
        state: edits.length === 0 ? 'edit-missing' : 'edit-ambiguous',
      }
    }
    edits[0]!.click()
    document.documentElement.dataset['socketTrustedPublisherEditId'] =
      connectionId
    return { __proto__: null, state: 'edit-selected' }
  }
  const buttons = [
    ...document.querySelectorAll<HTMLButtonElement>('button'),
  ].filter(
    button =>
      visible(button) &&
      !button.disabled &&
      button.getAttribute('aria-disabled') !== 'true',
  )
  const add = buttons.filter(button =>
    [
      'Add a trusted publisher',
      'Add trusted publisher',
      'Add trusted publisher connection',
    ].includes(buttonName(button)),
  )
  if (add.length > 1) {
    return { __proto__: null, state: 'add-ambiguous' }
  }
  if (add.length === 1) {
    add[0]!.click()
    return { __proto__: null, state: 'add-selected' }
  }
  const github = buttons.filter(
    button => buttonName(button) === 'GitHub Actions',
  )
  if (github.length > 1) {
    return { __proto__: null, state: 'provider-ambiguous' }
  }
  if (github.length === 1) {
    github[0]!.click()
    return { __proto__: null, state: 'provider-selected' }
  }
  return { __proto__: null, state: 'form-missing' }
}

// eslint-disable-next-line complexity -- injected DOM state machine
export function deleteTrustedPublisherRow(
  previous: BrowserBridgeInput['desired'],
  rowIds: typeof TRUSTED_PUBLISHER_ROW_ID_CONTRACT,
) {
  const visible = (element: Element) => element.getClientRects().length > 0
  const repositories = [
    ...document.querySelectorAll<HTMLElement>(rowIds.repositorySelector),
  ]
  const candidates: HTMLButtonElement[] = []
  for (let i = 0, count = repositories.length; i < count; i += 1) {
    const repository = repositories[i]!
    const repositoryId = repository.id
    if (
      !repositoryId.startsWith(rowIds.repositoryPrefix) ||
      !repositoryId.endsWith(rowIds.repositorySuffix)
    ) {
      continue
    }
    const connectionId = repositoryId.slice(
      rowIds.repositoryPrefix.length,
      -rowIds.repositorySuffix.length,
    )
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(connectionId)) {
      continue
    }
    const environmentId = `${rowIds.repositoryPrefix}${connectionId}${rowIds.environmentSuffix}`
    const workflowId = `${rowIds.repositoryPrefix}${connectionId}${rowIds.workflowSuffix}`
    const summary = repository.parentElement
    const wrapper = summary?.parentElement
    const environment = summary?.querySelector<HTMLElement>(
      `[id="${environmentId}"]`,
    )
    const workflow = summary?.querySelector<HTMLElement>(`[id="${workflowId}"]`)
    const permissionParts = [
      ...(summary?.querySelectorAll<HTMLElement>('span') || []),
    ].map(element => (element.textContent || '').trim())
    const permissionText = permissionParts.join(' ')
    if (
      !summary ||
      !wrapper ||
      wrapper === document.body ||
      summary.querySelectorAll(rowIds.repositorySelector).length !== 1 ||
      summary.querySelectorAll(`[id="${environmentId}"]`).length !== 1 ||
      summary.querySelectorAll(`[id="${workflowId}"]`).length !== 1 ||
      !environment ||
      !workflow ||
      permissionParts.filter(part => /^Permissions\s*:$/i.test(part)).length !==
        1 ||
      (repository.textContent || '').trim() !==
        `${previous.repositoryOwner}/${previous.repositoryName}` ||
      (workflow.textContent || '').trim() !== previous.workflowFilename ||
      (environment.textContent || '').trim() !== previous.environmentName ||
      /\bnpm publish\b/i.test(permissionText) !== previous.allowNpmPublish ||
      /\bnpm dist-tag\b/i.test(permissionText) !== previous.allowManageDistTags
    ) {
      continue
    }
    const forms = [
      ...wrapper.querySelectorAll<HTMLFormElement>(
        `[id="deleteOidc-${connectionId}"]`,
      ),
    ]
    if (forms.length > 1) {
      return { __proto__: null, state: 'delete-ambiguous' }
    }
    const form = forms[0]
    if (
      !form ||
      form.getAttribute('method')?.toUpperCase() !== 'POST' ||
      form.getAttribute('action') !== globalThis.location?.pathname
    ) {
      continue
    }
    const deletes = [
      ...form.querySelectorAll<HTMLButtonElement>(
        'button[type="submit"],input[type="submit"]',
      ),
    ]
      .filter(visible)
      .filter(button => {
        const label = (button.getAttribute('aria-label') || '').trim()
        const textContent = (button.textContent || '').trim()
        return (
          label === 'Delete OIDC trusted publisher connection' &&
          textContent === 'Delete'
        )
      })
    if (deletes.length > 1) {
      return { __proto__: null, state: 'delete-ambiguous' }
    }
    if (deletes.length === 1) {
      candidates.push(deletes[0]!)
    }
  }
  if (candidates.length !== 1) {
    return {
      __proto__: null,
      state: candidates.length === 0 ? 'delete-missing' : 'delete-ambiguous',
    }
  }
  candidates[0]!.click()
  return { __proto__: null, state: 'delete-selected' }
}
