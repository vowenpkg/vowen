import {
  createCliRenderer,
  type CliRenderer,
  type ScrollBoxRenderable,
} from '@opentui/core'
import { render } from '@opentui/solid'
import { createSignal, onCleanup } from 'solid-js/dist/solid.js'
import { createDefaultOpenTuiKeymap } from '@opentui/keymap/opentui'
import {
  colors,
  groups,
  agents,
  initialSelection,
  setupSelection,
  rowStatus,
  statusBackgrounds,
  statusColors,
} from './model.mts'
import { ui } from './ui.mts'
import { StatusBadge } from './badge.mts'
import { startWizardMascot } from './mascot.mts'
import { createStateMachine } from '../state-machine.mts'

export function scrollMenuToIndex(
  menu: ScrollBoxRenderable | undefined,
  index: number,
  visibleItems: number[],
) {
  const top = visibleItems.indexOf(index)
  if (menu && top >= 0) {
    if (top < menu.scrollTop) {
      menu.scrollTo(top)
    } else if (top + 1 > menu.scrollTop + menu.height) {
      menu.scrollTo(top + 1 - menu.height)
    }
  }
}

export function selectOnMouseDown(
  index: number,
  choose: (index: number) => void,
) {
  return () => choose(index)
}

export function groupHint(focus: number) {
  const group = groups[focus]
  return group ? `${focus >= 3 ? 'Optional. ' : ''}${group.hint}` : undefined
}

export function finishReview(
  index: number,
  count: number,
  finish: (value: unknown) => void,
  selection: () => unknown,
) {
  if (index !== count) {
    return false
  }
  finish(selection())
  return true
}

export function SetupApp({
  renderer,
  current,
  finish,
  errors = {},
}: {
  renderer: CliRenderer
  current: string[]
  finish: (value: unknown) => void
  errors?: Record<number, string>
}) {
  const [mascot, setMascot] = createSignal('🧙')
  onCleanup(startWizardMascot(setMascot))
  const installed = initialSelection(current)
  const [selected, setSelected] = createSignal(
    installed.map((value, index) => value || index < 3),
  )
  const [focus, setFocus] = createSignal(0)
  const [agent, setAgent] = createSignal(1)
  const [customize, setCustomize] = createSignal(false)
  const [snapshot, setSnapshot] = createSignal(false)
  const installedGithubCoverage = current.includes(
    'coverage/github-code-quality',
  )
  const [githubCoverage, setGithubCoverage] = createSignal(
    installedGithubCoverage,
  )
  const menuRef = { current: null as ScrollBoxRenderable | null }
  const detailsRef = { current: null as ScrollBoxRenderable | null }
  const count = groups.length + 4
  const enabledSnapshot = () => selected()[2]
  const names = () => [
    ...groups.map(group => group.name),
    `Agent integration · ${agents[agent()]}`,
    'Hook startup cache',
    'GitHub coverage upload',
    'Customize',
  ]
  const status = (index: number) => {
    if (index < groups.length) {
      return rowStatus({
        installed: installed[index],
        selected: selected()[index],
        optional: index >= 3,
        error: errors[index],
      })
    }
    if (index === groups.length) {
      return rowStatus({
        optional: true,
        selected: agent() > 0,
        error: errors[index],
      })
    }
    if (index === groups.length + 1) {
      return rowStatus({
        optional: true,
        selected: snapshot(),
        disabled: enabledSnapshot() ? undefined : 'Needs check runner',
        error: errors[index],
      })
    }
    if (index === groups.length + 2) {
      return rowStatus({
        installed: installedGithubCoverage,
        selected: githubCoverage(),
        optional: true,
        error: errors[index],
      })
    }
    return rowStatus({ error: errors[index] })
  }
  const disabled = () => status(focus()).kind === 'disabled'
  const marked = (index: number) =>
    index < groups.length
      ? selected()[index]
      : index === groups.length
        ? agent() > 0
        : index === groups.length + 1
          ? snapshot() && enabledSnapshot()
          : githubCoverage()
  const activate = () => {
    const index = focus()
    if (disabled()) {
      return
    }
    if (index < groups.length) {
      setSelected(values =>
        values.map((value, i) => (i === index ? !value : value)),
      )
    } else if (index === groups.length) {
      setAgent(value => (value + 1) % agents.length)
    } else if (index === groups.length + 1) {
      setSnapshot(value => !value)
    } else if (index === groups.length + 2) {
      setGithubCoverage(value => !value)
    } else if (index === count - 1) {
      setCustomize(value => !value)
    } else {
      finishReview(index, count, finish, () =>
        setupSelection(selected(), agent(), snapshot(), githubCoverage()),
      )
    }
  }
  const visible = () =>
    customize()
      ? [...Array(count).keys()]
      : [
          0,
          1,
          2,
          groups.length,
          groups.length + 1,
          groups.length + 2,
          count - 1,
        ]
  const choose = (index: number) => {
    setFocus(index)
    detailsRef.current?.scrollTo(0)
    const menu = menuRef.current
    scrollMenuToIndex(menu, index, visible())
  }
  const move = (direction: number) => {
    const choices = [...visible(), count]
    choose(
      choices[
        Math.max(
          0,
          Math.min(choices.length - 1, choices.indexOf(focus()) + direction),
        )
      ],
    )
  }
  const keymap = createDefaultOpenTuiKeymap(renderer)
  onCleanup(
    keymap.registerLayer({
      commands: [
        { name: 'setup.up', run: () => move(-1) },
        { name: 'setup.down', run: () => move(1) },
        { name: 'setup.toggle', run: activate },
        {
          name: 'setup.review',
          run: () =>
            finish(
              setupSelection(selected(), agent(), snapshot(), githubCoverage()),
            ),
        },
        {
          name: 'setup.footer',
          run: () => choose(focus() === count ? 0 : count),
        },
        { name: 'setup.quit', run: () => finish(null) },
        { name: 'setup.pageup', run: () => detailsRef.current?.scrollBy(-3) },
        { name: 'setup.pagedown', run: () => detailsRef.current?.scrollBy(3) },
      ],
      bindings: [
        { key: 'r', cmd: 'setup.review' },
        { key: 'tab', cmd: 'setup.footer' },
        { key: 'up', cmd: 'setup.up' },
        { key: 'k', cmd: 'setup.up' },
        { key: 'down', cmd: 'setup.down' },
        { key: 'j', cmd: 'setup.down' },
        { key: 'return', cmd: 'setup.toggle' },
        { key: 'space', cmd: 'setup.toggle' },
        { key: 'q', cmd: 'setup.quit' },
        { key: 'escape', cmd: 'setup.quit' },
        { key: 'pageup', cmd: 'setup.pageup' },
        { key: 'pagedown', cmd: 'setup.pagedown' },
      ],
    }),
  )
  const detail = () =>
    groupHint(focus()) ??
    (focus() === groups.length
      ? 'Install repository hooks for the selected agent. Activation may require agent approval.'
      : focus() === count - 1
        ? 'Choose language tools, GitHub Actions, and hook startup caching.'
        : focus() === groups.length + 2
          ? 'Opt in to GitHub Code Quality uploads. Requires Vowen coverage/accumulate, .config/coverage.json, check and test:integration scripts. A supported GitHub plan is required and may affect billing; agent-browser enables the repository setting after setup.'
          : focus() === count
            ? 'Preview files and commands before applying.'
            : 'Cache hook startup with a local V8 snapshot. Requires the check runner.')
  return ui(
    'box',
    {
      width: '100%',
      height: '100%',
      padding: 1,
      flexDirection: 'column',
      backgroundColor: colors.background,
    },
    ui(
      'box',
      { flexDirection: 'row', height: 1, flexShrink: 0, marginBottom: 1 },
      ui('text', () => ({
        content: `Vowen  /  Setup wizard ${mascot()}`,
        fg: colors.blue,
        flexGrow: 1,
      })),
      ui('text', { content: '01  CONFIGURE', fg: colors.muted }),
    ),
    ui('text', {
      content:
        'Recommended: connect your agent, run checks, and keep code consistent.',
      fg: colors.muted,
      height: 1,
      flexShrink: 0,
      marginBottom: 1,
    }),
    ui(
      'scrollbox',
      {
        id: 'setup-options',
        ref: menuRef,
        height: count,
        maxHeight: count,
        flexGrow: 0,
        flexShrink: 1,
        minHeight: 5,
        scrollY: true,
        scrollX: false,
        marginBottom: 1,
        scrollbarOptions: { showArrows: false },
      },
      ...Array.from({ length: count }, (_, index) =>
        ui(
          'box',
          () => ({
            id: `setup-row-${index}`,
            width: '100%',
            visible: visible().includes(index),
            height: 1,
            flexShrink: 0,
            flexDirection: 'row',
            alignItems: 'center',
            backgroundColor:
              focus() === index ? statusBackgrounds.neutral : colors.background,
            onMouseDown: selectOnMouseDown(index, choose),
          }),
          ui('text', () => ({
            id: `setup-indicator-${index}`,
            content:
              index === count - 1
                ? customize()
                  ? '▾'
                  : '▸'
                : marked(index)
                  ? '✓'
                  : '●',
            fg: statusColors[status(index).kind],
            width: 3,
            height: 1,
          })),
          ui('text', () => ({
            content: names()[index],
            fg: status(index).kind === 'disabled' ? colors.gray : colors.text,
            width: 29,
            height: 1,
          })),
          () =>
            focus() === index &&
            !['neutral', 'optional'].includes(status(index).kind)
              ? StatusBadge(() => status(index))
              : null,
        ),
      ),
    ),
    ui(
      'scrollbox',
      {
        id: 'setup-details',
        ref: detailsRef,
        height: 5,
        flexGrow: 1,
        flexShrink: 0,
        scrollY: true,
        scrollX: false,
        contentOptions: { gap: 1 },
        scrollbarOptions: { showArrows: false },
      },
      () =>
        disabled()
          ? null
          : ui('text', () => ({
              content: focus() === count ? 'Review changes' : names()[focus()],
              fg: colors.blue,
              bold: true,
              flexShrink: 0,
            })),
      () =>
        !['error', 'disabled'].includes(status(focus()).kind)
          ? null
          : ui('text', () => ({
              content: status(focus()).message,
              fg: statusColors[status(focus()).kind],
              wrapMode: 'word',
              flexShrink: 0,
            })),
      () =>
        disabled()
          ? null
          : ui('text', () => ({
              content: detail(),
              fg: colors.text,
              wrapMode: 'word',
              flexShrink: 0,
            })),
    ),
    ui('text', () => ({
      content: ' Review changes ',
      fg: colors.text,
      bg: focus() === count ? colors.blue : statusBackgrounds.neutral,
      width: 20,
      onMouseDown: () => {
        if (focus() === count) {
          activate()
        } else {
          choose(count)
        }
      },
      height: 1,
      flexShrink: 0,
      marginTop: 1,
    })),
    ui('text', {
      content: '↑↓ choose · Enter change · r review · Tab action · Esc quit',
      fg: colors.blue,
      height: 1,
      flexShrink: 0,
    }),
  )
}
export const WIZARD_SESSION_STATE = Object.freeze({
  OPEN: 'open',
  CLOSED: 'closed',
})

type WizardSessionState =
  (typeof WIZARD_SESSION_STATE)[keyof typeof WIZARD_SESSION_STATE]

const WIZARD_TRANSITIONS: Record<
  WizardSessionState,
  readonly WizardSessionState[]
> = Object.freeze({
  [WIZARD_SESSION_STATE.OPEN]: Object.freeze([WIZARD_SESSION_STATE.CLOSED]),
  [WIZARD_SESSION_STATE.CLOSED]: Object.freeze([]),
})

export async function runSetup(
  current: string[],
  errors: Record<number, string> = {},
  dependencies: {
    createRenderer?: typeof createCliRenderer
    render?: typeof render
  } = {},
) {
  const createRenderer = dependencies.createRenderer ?? createCliRenderer
  const renderTree = dependencies.render ?? render
  let settle!: (value: unknown) => void
  const result = new Promise(resolve => {
    settle = resolve
  })
  const session = createStateMachine(
    WIZARD_SESSION_STATE.OPEN,
    WIZARD_TRANSITIONS,
  )
  const transitionToClosed = (value: unknown) => {
    if (!session.transition(WIZARD_SESSION_STATE.CLOSED)) {
      return false
    }
    settle(value)
    return true
  }
  const finish = (value: unknown) => {
    transitionToClosed(value)
  }
  const renderer = await createRenderer({
    exitOnCtrlC: false,
    consoleMode: 'disabled',
    backgroundColor: colors.background,
    onDestroy: () => transitionToClosed(null),
  })
  const resize = (width: number, height: number) => {
    if (width < 80 || height < 24) {
      transitionToClosed(null)
    }
  }
  const interrupt = () => transitionToClosed(null)
  renderer.on('resize', resize)
  process.once('SIGTERM', interrupt)
  process.once('SIGINT', interrupt)
  try {
    await renderTree(
      () => SetupApp({ renderer, current, finish, errors }),
      renderer,
    )
    return await result
  } finally {
    process.removeListener('SIGTERM', interrupt)
    process.removeListener('SIGINT', interrupt)
    renderer.off('resize', resize)
    renderer.destroy()
  }
}
