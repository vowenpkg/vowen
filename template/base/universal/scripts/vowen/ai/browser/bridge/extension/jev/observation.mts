export interface BrowserJevDomSnapshot {
  activeTaskTab: true
  authenticated: boolean
  capabilities: {
    frames: boolean
    keyboardWidgets: boolean
    nestedScrolling: boolean
    popups: boolean
    shadowRoots: boolean
    uploads: boolean
  }
  capturedAtMs: number
  durationMs: number
  documentId: string
  freshnessToken: string
  nodes: Array<{
    enabled: boolean
    frameId: string
    geometry: { height: number; width: number; x: number; y: number }
    id: string
    name: string
    occluded: boolean
    options: string[]
    role: string
    scrollable: boolean
    selected?: boolean | undefined
    text?: string | undefined
    value?: string | undefined
  }>
  slackMessages?: string[] | undefined
  surface: 'page'
  unsupported: string[]
  url: string
}

export function captureBrowserJevDom(
  options?: { allowedOrigins?: readonly string[] | undefined } | undefined,
): BrowserJevDomSnapshot {
  const configuration = { __proto__: null, ...options }
  const { allowedOrigins = [location.origin] } = configuration

  const startedAt = performance.now()
  const nodes: BrowserJevDomSnapshot['nodes'] = []
  const unsupported = new Set<string>()
  let sawNestedScrolling = false
  let sawShadowRoot = false
  if (!allowedOrigins.includes(location.origin)) {
    throw new Error('TARGET_NOT_ALLOWED')
  }

  function bounded(value: string | null | undefined, maximum = 160): string {
    return (value ?? '').trim().replace(/\s+/gu, ' ').slice(0, maximum)
  }

  function hashText(value: string): string {
    let hash = 2_166_136_261
    for (let index = 0, { length } = value; index < length; index += 1) {
      hash ^= value.charCodeAt(index)
      hash = Math.imul(hash, 16_777_619)
    }
    return (hash >>> 0).toString(16)
  }

  function captureSlackMessages(): string[] | undefined {
    if (location.origin !== 'https://app.slack.com') {
      return undefined
    }
    const surface =
      document.querySelector('[data-qa="thread-panel"]') ??
      document.querySelector('[data-qa="messages_view"]') ??
      document.querySelector('main') ??
      document.body
    const messageContainers = surface.querySelectorAll<HTMLElement>(
      '[data-qa="message_container"]',
    )
    const messages =
      messageContainers.length > 0
        ? messageContainers
        : surface.querySelectorAll<HTMLElement>('[data-qa="virtual-list-item"]')
    const output: string[] = []
    let totalLength = 0
    for (
      let index = messages.length - 1;
      index >= 0 && output.length < 100;
      index -= 1
    ) {
      const text = (messages[index]?.innerText ?? '')
        .trim()
        .replace(/\s+/gu, ' ')
      if (!text) {
        continue
      }
      const boundedText = text.slice(0, 2000)
      if (totalLength + boundedText.length > 48_000) {
        break
      }
      output.push(boundedText)
      totalLength += boundedText.length
    }
    return output.toReversed()
  }

  function roleOf(element: Element): string {
    const explicit = element.getAttribute('role')
    if (explicit) {
      return explicit.toLowerCase()
    }
    const tag = element.tagName.toLowerCase()
    if (tag === 'a') {
      return 'link'
    }
    if (tag === 'button') {
      return 'button'
    }
    if (tag === 'select') {
      return 'combobox'
    }
    if (tag === 'textarea') {
      return 'textbox'
    }
    if (tag === 'input') {
      const type = (element.getAttribute('type') ?? 'text').toLowerCase()
      return type === 'checkbox'
        ? 'checkbox'
        : type === 'search'
          ? 'searchbox'
          : 'textbox'
    }
    return tag
  }

  function accessibleName(element: Element): string {
    const labelledBy = element.getAttribute('aria-labelledby')
    const labelled = labelledBy
      ? labelledBy
          .split(/\s+/u)
          .map(id => document.getElementById(id)?.textContent ?? '')
          .join(' ')
      : ''
    return bounded(
      element.getAttribute('aria-label') ||
        labelled ||
        element.getAttribute('placeholder') ||
        element.textContent,
    )
  }

  function visibleElement(element: HTMLElement): boolean {
    const style = getComputedStyle(element)
    return !(
      element.hidden ||
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      element.closest('[aria-hidden="true"]')
    )
  }

  function usableRectangle(element: HTMLElement): DOMRect | undefined {
    const rectangle = element.getBoundingClientRect()
    const values = [rectangle.x, rectangle.y, rectangle.width, rectangle.height]
    return values.every(Number.isFinite) &&
      rectangle.width > 0 &&
      rectangle.height > 0
      ? rectangle
      : undefined
  }

  function appendNode(
    element: HTMLElement,
    input: HTMLInputElement | undefined,
    rectangle: DOMRect,
    role: string,
  ): void {
    const centerX = rectangle.x + rectangle.width / 2
    const centerY = rectangle.y + rectangle.height / 2
    const occluded = pointIsOccluded(element, centerX, centerY)
    const scrollable =
      element.hasAttribute('data-jev-scroll') ||
      element.scrollHeight > element.clientHeight ||
      element.scrollWidth > element.clientWidth
    sawNestedScrolling ||= scrollable
    const localId = `top:n${nodes.length}`
    const value = elementValue(element, input)
    const selectOptions =
      element instanceof HTMLSelectElement
        ? [...element.options].slice(0, 32).map(option => bounded(option.label))
        : []
    nodes.push({
      enabled: !(
        'disabled' in element &&
        (element as HTMLButtonElement | HTMLInputElement).disabled
      ),
      frameId: 'top',
      geometry: {
        height: rectangle.height,
        width: rectangle.width,
        x: rectangle.x,
        y: rectangle.y,
      },
      id: localId,
      name: accessibleName(element),
      occluded,
      options: selectOptions,
      role,
      scrollable,
      ...selectedState(input),
      ...textState(element),
      ...(value === undefined ? {} : { value: bounded(value) }),
    })
  }

  function pointIsOccluded(
    element: HTMLElement,
    x: number,
    y: number,
  ): boolean {
    let target: Element = element
    let root = element.getRootNode()
    while (root instanceof ShadowRoot) {
      const innerHit = root.elementFromPoint(x, y)
      if (
        innerHit === null ||
        (innerHit !== target && !target.contains(innerHit))
      ) {
        return true
      }
      target = root.host
      root = target.getRootNode()
    }
    const outerHit = document.elementFromPoint(x, y)
    return (
      outerHit === null || (outerHit !== target && !target.contains(outerHit))
    )
  }

  function elementValue(
    element: HTMLElement,
    input: HTMLInputElement | undefined,
  ): string | undefined {
    return (
      input?.value ??
      (element instanceof HTMLTextAreaElement ||
      element instanceof HTMLSelectElement
        ? element.value
        : undefined)
    )
  }

  function selectedState(input: HTMLInputElement | undefined): {
    selected?: boolean | undefined
  } {
    return input?.type === 'checkbox' ? { selected: input.checked } : {}
  }

  function textState(element: HTMLElement): { text?: string | undefined } {
    const text = bounded(element.textContent)
    return text ? { text } : {}
  }

  function captureElement(element: HTMLElement): void {
    if (!visibleElement(element)) {
      return
    }
    const input = element instanceof HTMLInputElement ? element : undefined
    const fieldType = input?.type.toLowerCase()
    if (fieldType === 'file') {
      unsupported.add('uploads')
      return
    }
    if (
      fieldType === 'password' ||
      /(?:secret|token)/iu.test(fieldType ?? '')
    ) {
      return
    }
    const role = roleOf(element)
    if (['grid', 'slider', 'spinbutton', 'tree'].includes(role)) {
      unsupported.add('keyboard-widgets')
      return
    }
    const rectangle = usableRectangle(element)
    if (rectangle) {
      appendNode(element, input, rectangle, role)
    }
  }

  function visit(root: Document | ShadowRoot): void {
    const elements = root.querySelectorAll<HTMLElement>('*')
    for (let index = 0, { length } = elements; index < length; index += 1) {
      if (nodes.length >= 64) {
        return
      }
      const element = elements[index]!
      if (
        element.matches(
          'a[href],button,input,select,textarea,[role],[tabindex],[data-jev-scroll]',
        )
      ) {
        captureElement(element)
      }
      if (element.shadowRoot) {
        sawShadowRoot = true
        visit(element.shadowRoot)
      }
    }
  }

  if (document.querySelector('iframe')) {
    unsupported.add('frames')
  }
  if (document.querySelector('a[target="_blank"]')) {
    unsupported.add('popups')
  }
  visit(document)
  const fingerprint = nodes
    .map(
      node =>
        `${node.id}:${node.role}:${node.name}:${node.value ?? ''}:${node.geometry.x}:${node.geometry.y}:${node.geometry.width}:${node.geometry.height}:${String(node.occluded)}`,
    )
    .join('|')
  const navigationId = (
    globalThis as typeof globalThis & {
      navigation?:
        | {
            currentEntry?: { id?: string | undefined } | undefined
          }
        | undefined
    }
  ).navigation?.currentEntry?.id
  const slackMessages = captureSlackMessages()
  const documentId = `document-${
    navigationId
      ? navigationId.replace(/[^A-Za-z0-9._:-]/gu, '-').slice(0, 55)
      : hashText(`${performance.timeOrigin}:${location.origin}`)
  }`
  return {
    activeTaskTab: true,
    authenticated:
      location.origin === 'https://github.com'
        ? Boolean(
            document.querySelector<HTMLMetaElement>('meta[name="user-login"]')
              ?.content,
          )
        : Boolean(
            document.querySelector(
              'a[href^="/settings/"],button[aria-label*="account" i],[data-testid="user-menu"]',
            ),
          ),
    capabilities: {
      frames: false,
      keyboardWidgets: false,
      nestedScrolling: sawNestedScrolling,
      popups: false,
      shadowRoots: sawShadowRoot,
      uploads: false,
    },
    capturedAtMs: Date.now(),
    documentId,
    durationMs: Math.max(0, performance.now() - startedAt),
    freshnessToken: `dom-${hashText(fingerprint)}`,
    nodes,
    ...(slackMessages === undefined ? {} : { slackMessages }),
    surface: 'page',
    unsupported: [...unsupported].toSorted(),
    url: `${location.origin}${location.pathname}`,
  }
}
