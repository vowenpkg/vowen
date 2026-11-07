import type { BrowserBridgeInput } from '../types.mts'
import type { TrustedPublisherPermissionBinding } from '../../protocol/contract.mts'

export function changeTrustedPublisherDistTagPermission(
  expected: TrustedPublisherPermissionBinding,
) {
  function uniqueInput(scope: ParentNode, name: string) {
    const matches = [
      ...scope.querySelectorAll<HTMLInputElement>(`[name="${name}"]`),
    ]
    return matches.length === 1 ? matches[0] : undefined
  }

  function controlsForForm() {
    const owner = uniqueInput(document, 'repositoryOwner')
    const form = owner?.form
    if (!owner || !form) {
      return undefined
    }
    const repository = uniqueInput(form, 'repositoryName')
    const workflow = uniqueInput(form, 'workflowName')
    const environment = uniqueInput(form, 'githubEnvironmentName')
    const directPublish = form.querySelector<HTMLInputElement>(
      '#oidc-allow-publish',
    )
    const distTags = form.querySelector<HTMLInputElement>(
      '#oidc-allow-manage-dist-tags',
    )
    return directPublish && distTags && environment && repository && workflow
      ? {
          owner,
          form,
          repository,
          workflow,
          environment,
          directPublish,
          distTags,
        }
      : undefined
  }

  function formIsBoundToExpectedEdit() {
    return (
      document.documentElement.dataset['socketTrustedPublisherEditId'] ===
      expected.id
    )
  }

  function formMatchesObservedState(
    controls: NonNullable<ReturnType<typeof controlsForForm>>,
  ) {
    const {
      owner,
      form,
      repository,
      workflow,
      environment,
      directPublish,
      distTags,
    } = controls
    return (
      formIsBoundToExpectedEdit() &&
      owner.value === expected.repositoryOwner &&
      repository.value === expected.repositoryName &&
      workflow.value === expected.workflowFilename &&
      environment.value === expected.environmentName &&
      directPublish.checked ===
        expected.permissions.includes('createPackage') &&
      distTags.checked === expected.permissions.includes('manageDistTags') &&
      [...form.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
        .length === 2 &&
      form.querySelectorAll('#oidc-allow-publish').length === 1 &&
      form.querySelectorAll('#oidc-allow-manage-dist-tags').length === 1
    )
  }

  function findSaveButton(form: HTMLFormElement) {
    const visible = (element: Element) => element.getClientRects().length > 0
    const buttons = [
      ...form.querySelectorAll<HTMLElement>('button,input[type="submit"]'),
    ]
      .filter(visible)
      .filter(
        element =>
          (
            element.getAttribute('aria-label') ||
            `${element.textContent || ''} ${'value' in element ? element.value : ''}`
          ).trim() === 'Save changes',
      )
    const saveButton = buttons.length === 1 ? buttons[0] : undefined
    return saveButton &&
      !('disabled' in saveButton && saveButton.disabled) &&
      saveButton.getAttribute('aria-disabled') !== 'true'
      ? saveButton
      : undefined
  }

  function observedInputsRemainUnchanged(
    controls: NonNullable<ReturnType<typeof controlsForForm>>,
    identityValues: readonly string[],
    otherInputs: readonly HTMLInputElement[],
    otherValues: readonly string[],
  ) {
    const { owner, form, repository, workflow, environment } = controls
    const identityInputs = [owner, repository, workflow, environment]
    return (
      owner.isConnected &&
      form.isConnected &&
      owner.form === form &&
      formIsBoundToExpectedEdit() &&
      identityInputs.every(
        (control, index) =>
          control.isConnected &&
          control.value === identityValues[index] &&
          uniqueInput(form, control.name) === control,
      ) &&
      otherInputs.every(
        (control, index) =>
          control.isConnected && control.value === otherValues[index],
      )
    )
  }

  const controls = controlsForForm()
  if (!controls) {
    return { __proto__: null, state: 'form-missing' }
  }
  const permissions = expected.permissions
  const known = new Set([
    'createPackage',
    'createStagedPackage',
    'manageDistTags',
  ])
  if (permissions.some(permission => !known.has(permission))) {
    return { __proto__: null, state: 'permission-unknown' }
  }
  if (!formIsBoundToExpectedEdit()) {
    return { __proto__: null, state: 'edit-identity-mismatch' }
  }
  if (!formMatchesObservedState(controls)) {
    return { __proto__: null, state: 'observation-mismatch' }
  }
  if (controls.distTags.checked) {
    return { __proto__: null, state: 'unchanged' }
  }
  const saveButton = findSaveButton(controls.form)
  if (!saveButton) {
    return { __proto__: null, state: 'save-control-mismatch' }
  }
  const identityValues = [
    expected.repositoryOwner,
    expected.repositoryName,
    expected.workflowFilename,
    expected.environmentName,
  ]
  const otherInputs = [
    ...controls.form.querySelectorAll<HTMLInputElement>(
      'input:not([type="checkbox"])',
    ),
  ].filter(
    control =>
      ![
        controls.owner,
        controls.repository,
        controls.workflow,
        controls.environment,
      ].includes(control),
  )
  const otherInputValues = otherInputs.map(control => control.value)
  controls.distTags.click()
  if (
    !controls.distTags.checked ||
    controls.directPublish.checked !== permissions.includes('createPackage')
  ) {
    return { __proto__: null, state: 'checkbox-mismatch' }
  }
  if (
    !observedInputsRemainUnchanged(
      controls,
      identityValues,
      otherInputs,
      otherInputValues,
    )
  ) {
    return { __proto__: null, state: 'form-changed' }
  }
  saveButton.click()
  return { __proto__: null, state: 'saving' }
}

export function confirmTrustedPublisherDelete() {
  const visible = (element: Element) => element.getClientRects().length > 0
  const controls = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .filter(visible)
    .filter(button => {
      const name = (
        button.getAttribute('aria-label') ||
        button.textContent ||
        ''
      )
        .trim()
        .replace(/\s+/g, ' ')
      return name === 'Delete trusted publisher'
    })
  if (controls.length > 1) {
    return { __proto__: null, state: 'delete-confirmation-ambiguous' }
  }
  if (controls.length === 0) {
    return { __proto__: null, state: 'delete-confirmation-missing' }
  }
  controls[0]!.click()
  return { __proto__: null, state: 'deleting' }
}

export function fillTrustedPublisherForm(
  desired: BrowserBridgeInput['desired'],
) {
  const repositoryOwner = document.querySelector<HTMLInputElement>(
    '[name="repositoryOwner"]',
  )
  const form = repositoryOwner?.form
  if (!repositoryOwner || !form) {
    return { __proto__: null, state: 'field-missing' }
  }
  const field = (name: string) =>
    form.querySelector<HTMLInputElement>(`[name="${name}"]`)
  const names = [
    'githubEnvironmentName',
    'repositoryName',
    'repositoryOwner',
    'workflowName',
  ]
  if (names.some(name => !field(name))) {
    return { __proto__: null, state: 'field-missing' }
  }
  const directPublish = form.querySelector<HTMLInputElement>(
    '#oidc-allow-publish',
  )
  const manageDistTags = form.querySelector<HTMLInputElement>(
    '#oidc-allow-manage-dist-tags',
  )
  if (!directPublish || !manageDistTags) {
    return { __proto__: null, state: 'field-missing' }
  }
  const setValue = (name: string, value: string) => {
    const control = field(name)!
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set
    if (setter) {
      setter.call(control, value)
    } else {
      control.value = value
    }
    control.dispatchEvent(new Event('input', { bubbles: true }))
    control.dispatchEvent(new Event('change', { bubbles: true }))
  }
  const setChecked = (
    control: HTMLInputElement,
    config: { value: boolean },
  ) => {
    if (control.checked !== config.value) {
      control.click()
    }
  }
  setValue('repositoryOwner', desired.repositoryOwner)
  setValue('repositoryName', desired.repositoryName)
  setValue('workflowName', desired.workflowFilename)
  setValue('githubEnvironmentName', desired.environmentName)
  setChecked(directPublish, { value: desired.allowNpmPublish })
  setChecked(manageDistTags, { value: desired.allowManageDistTags })
  const settled =
    field('repositoryOwner')!.value === desired.repositoryOwner &&
    field('repositoryName')!.value === desired.repositoryName &&
    field('workflowName')!.value === desired.workflowFilename &&
    field('githubEnvironmentName')!.value === desired.environmentName &&
    directPublish.checked === desired.allowNpmPublish &&
    manageDistTags.checked === desired.allowManageDistTags
  return { __proto__: null, state: settled ? 'filled' : 'fill-unsettled' }
}

export function saveTrustedPublisherForm(
  desired: BrowserBridgeInput['desired'],
) {
  const repositoryOwner = document.querySelector<HTMLInputElement>(
    '[name="repositoryOwner"]',
  )
  const form = repositoryOwner?.form
  if (!repositoryOwner || !form) {
    return { __proto__: null, state: 'fill-unsettled' }
  }
  const field = (name: string) =>
    form.querySelector<HTMLInputElement>(`[name="${name}"]`)
  const directPublish = form.querySelector<HTMLInputElement>(
    '#oidc-allow-publish',
  )
  const manageDistTags = form.querySelector<HTMLInputElement>(
    '#oidc-allow-manage-dist-tags',
  )
  const formIsSettled = () =>
    field('repositoryOwner')?.value === desired.repositoryOwner &&
    field('repositoryName')?.value === desired.repositoryName &&
    field('workflowName')?.value === desired.workflowFilename &&
    field('githubEnvironmentName')?.value === desired.environmentName &&
    directPublish?.checked === desired.allowNpmPublish &&
    manageDistTags?.checked === desired.allowManageDistTags
  if (!formIsSettled()) {
    return { __proto__: null, state: 'fill-unsettled' }
  }
  const visible = (element: Element) => element.getClientRects().length > 0
  const controls = [
    ...form.querySelectorAll<HTMLElement>('button,input[type="submit"]'),
  ]
    .filter(visible)
    .filter(element => {
      const name = (
        element.getAttribute('aria-label') ||
        `${element.textContent || ''} ${'value' in element ? element.value : ''}`
      )
        .trim()
        .replace(/\s+/g, ' ')
      return (
        name === 'Save changes' ||
        name === 'Set up new trusted publisher connection'
      )
    })
  if (controls.length !== 1) {
    return {
      __proto__: null,
      state: controls.length === 0 ? 'save-missing' : 'save-ambiguous',
    }
  }
  const control = controls[0]!
  if (
    ('disabled' in control && control.disabled) ||
    control.getAttribute('aria-disabled') === 'true'
  ) {
    return { __proto__: null, state: 'save-disabled' }
  }
  control.click()
  return { __proto__: null, state: 'saving' }
}
