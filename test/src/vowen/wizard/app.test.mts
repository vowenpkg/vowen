import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { testRender, useRenderer } from '@opentui/solid'
import {
  SetupApp,
  WIZARD_SESSION_STATE,
  finishReview,
  groupHint,
  runSetup,
  scrollMenuToIndex,
} from '../../../../src/vowen/wizard/app.mts'

test('wizard helper handles optional group hints and review activation', () => {
  assert.match(groupHint(0) ?? '', /Consistent indentation/)
  assert.match(groupHint(4) ?? '', /^Optional\./)
  assert.equal(groupHint(99), undefined)

  const finished: unknown[] = []
  let selected = false
  assert.equal(
    finishReview(
      2,
      8,
      value => finished.push(value),
      () => {
        selected = true
        return 'selection'
      },
    ),
    false,
  )
  assert.equal(selected, false)
  assert.equal(
    finishReview(
      8,
      8,
      value => finished.push(value),
      () => 'selection',
    ),
    true,
  )
  assert.deepEqual(finished, ['selection'])
})

test('visual setup cancels when resized below the minimum dimensions', async () => {
  const renderer = new EventEmitter() as EventEmitter & { destroy: () => void }
  renderer.destroy = () => {}
  const result = runSetup(
    [],
    {},
    {
      createRenderer: async () => renderer as never,
      render: async () => {},
    },
  )
  await new Promise(resolve => setTimeout(resolve, 0))
  renderer.emit('resize', 100, 30)
  renderer.emit('resize', 100, 20)
  assert.equal(await result, null)
})

test('visual setup handles process termination while open', async () => {
  const renderer = new EventEmitter() as EventEmitter & { destroy: () => void }
  renderer.destroy = () => {}
  const result = runSetup(
    [],
    {},
    {
      createRenderer: async () => renderer as never,
      render: async () => {},
    },
  )
  await new Promise(resolve => setTimeout(resolve, 0))
  process.emit('SIGTERM')
  assert.equal(await result, null)
})

test('wizard session state machine prevents double-settlement and transitions out of closed', async () => {
  assert.equal(Object.isFrozen(WIZARD_SESSION_STATE), true)
  assert.deepEqual(WIZARD_SESSION_STATE, {
    OPEN: 'open',
    CLOSED: 'closed',
  })

  let capturedOnDestroy: (() => void) | undefined
  const renderer = new EventEmitter() as EventEmitter & { destroy: () => void }
  renderer.destroy = () => {
    capturedOnDestroy?.()
  }
  const result = runSetup(
    [],
    {},
    {
      createRenderer: async (options: { onDestroy?: () => void }) => {
        capturedOnDestroy = options.onDestroy
        return renderer as never
      },
      render: async () => {},
    },
  )
  await new Promise(resolve => setTimeout(resolve, 0))
  renderer.emit('resize', 60, 20)
  process.emit('SIGINT')
  process.emit('SIGTERM')
  capturedOnDestroy?.()
  assert.equal(await result, null)
})

test('wizard session settles once with SIGINT, onDestroy, and scrollMenuToIndex bounds', async () => {
  const renderer = new EventEmitter() as EventEmitter & { destroy: () => void }
  let destroyCallback: (() => void) | undefined
  renderer.destroy = () => {
    destroyCallback?.()
  }
  const sigintResult = runSetup(
    [],
    {},
    {
      createRenderer: async (options: { onDestroy?: () => void }) => {
        destroyCallback = options.onDestroy
        return renderer as never
      },
      render: async () => {},
    },
  )
  await new Promise(resolve => setTimeout(resolve, 0))
  process.emit('SIGINT')
  renderer.emit('resize', 40, 10)
  assert.equal(await sigintResult, null)

  let onDestroyTrigger: (() => void) | undefined
  const destroyRenderer = new EventEmitter() as EventEmitter & {
    destroy: () => void
  }
  destroyRenderer.destroy = () => {}
  const destroyResult = runSetup(
    [],
    {},
    {
      createRenderer: async (options: { onDestroy?: () => void }) => {
        onDestroyTrigger = options.onDestroy
        return destroyRenderer as never
      },
      render: async () => {},
    },
  )
  await new Promise(resolve => setTimeout(resolve, 0))
  onDestroyTrigger?.()
  assert.equal(await destroyResult, null)

  const scrolledTo: number[] = []
  const menu = {
    scrollTop: 3,
    height: 4,
    scrollTo(top: number) {
      scrolledTo.push(top)
    },
  }
  scrollMenuToIndex(menu as never, 1, [0, 1, 2, 3, 4, 5, 6, 7])
  scrollMenuToIndex(menu as never, 7, [0, 1, 2, 3, 4, 5, 6, 7])
  assert.deepEqual(scrolledTo, [1, 4])
})

test('SetupApp activates review via keyboard and mouse click', async () => {
  const finished: unknown[] = []
  const session = await testRender(
    () =>
      SetupApp({
        renderer: useRenderer(),
        current: [],
        finish: value => finished.push(value),
      }),
    { width: 100, height: 30 },
  )
  try {
    await session.renderOnce()
    const rootChildren = session.renderer.root.getChildren()[0].getChildren()
    const reviewButton = rootChildren.at(-2) as { x: number; y: number }
    await session.mockMouse.click(reviewButton.x + 1, reviewButton.y)
    await session.renderOnce()
    await session.mockMouse.click(reviewButton.x + 1, reviewButton.y)
    await session.renderOnce()
    assert.equal(finished.length, 1)
    assert.deepEqual(finished[0], {
      ids: ['settings/editorconfig', 'settings/quality', 'hook/check'],
      agent: 'codex',
      snapshot: false,
      githubCoverage: false,
    })
  } finally {
    session.renderer.destroy()
  }
})
