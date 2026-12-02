import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  VISITORS,
  EFFECTS,
  wizardAnimationsEnabled,
  chooseVisitor,
  chooseTransformationEffect,
  nextVisitorDelay,
  startWizardMascot,
} from '../../../../src/vowen/wizard/mascot.mts'

test('animation switch accepts case-insensitive numeric, long and short booleans', () => {
  for (const value of ['0', 'no', 'NO', 'n', 'N', 'false', ' FALSE ']) {
    assert.equal(wizardAnimationsEnabled(value), false)
  }
  for (const value of ['1', 'yes', 'YES', 'y', 'Y', 'true', ' TRUE ', '']) {
    assert.equal(wizardAnimationsEnabled(value), true)
  }
})

test('random draws span the visitor and effect pools without repeating the previous visitor', () => {
  assert.deepEqual(
    VISITORS.map((_, i) =>
      chooseVisitor(undefined, () => (i + 0.5) / VISITORS.length),
    ),
    [...VISITORS],
  )
  assert.deepEqual(
    EFFECTS.map((_, i) =>
      chooseTransformationEffect(() => (i + 0.5) / EFFECTS.length),
    ),
    [...EFFECTS],
  )
  for (const previous of VISITORS) {
    for (const draw of [0, 0.5, 0.999999]) {
      assert.notEqual(
        chooseVisitor(previous, () => draw),
        previous,
      )
    }
  }
  assert.equal(
    nextVisitorDelay(() => 0),
    18_000,
  )
  assert.equal(
    nextVisitorDelay(() => 0.999999),
    94_999,
  )
  assert.ok(!(EFFECTS as readonly string[]).includes('💨'))
})

test('mascot shows effect, visitor, effect, wizard and cancels future updates on cleanup', t => {
  const previous = process.env.VOWEN_WIZARD_ANIMATIONS
  process.env.VOWEN_WIZARD_ANIMATIONS = '1'
  t.after(() => {
    if (previous === undefined) {
      delete process.env.VOWEN_WIZARD_ANIMATIONS
    } else {
      process.env.VOWEN_WIZARD_ANIMATIONS = previous
    }
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const frames: string[] = []
  const stop = startWizardMascot(
    frame => frames.push(frame),
    () => 0,
  )
  t.mock.timers.tick(18_000)
  t.mock.timers.tick(350)
  t.mock.timers.tick(1000)
  t.mock.timers.tick(350)
  assert.deepEqual(frames, ['✨', '🐸', '✨', '🧙'])
  stop()
  t.mock.timers.tick(100_000)
  assert.equal(frames.length, 4)
})

test('disabled animations never change the screenshot mascot', t => {
  const previous = process.env.VOWEN_WIZARD_ANIMATIONS
  process.env.VOWEN_WIZARD_ANIMATIONS = '0'
  t.after(() => {
    if (previous === undefined) {
      delete process.env.VOWEN_WIZARD_ANIMATIONS
    } else {
      process.env.VOWEN_WIZARD_ANIMATIONS = previous
    }
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const frames: string[] = []
  const stop = startWizardMascot(frame => frames.push(frame))
  t.mock.timers.tick(100_000)
  stop()
  assert.deepEqual(frames, [])
})

test('mascot timer does not update after it has been stopped', t => {
  const previous = process.env.VOWEN_WIZARD_ANIMATIONS
  process.env.VOWEN_WIZARD_ANIMATIONS = 'true'
  t.after(() => {
    if (previous === undefined) {
      delete process.env.VOWEN_WIZARD_ANIMATIONS
    } else {
      process.env.VOWEN_WIZARD_ANIMATIONS = previous
    }
  })
  let callback: (() => void) | undefined
  let cleared = false
  const shown: string[] = []
  const stop = startWizardMascot(
    value => shown.push(value),
    () => 0,
    {
      set: ((action: TimerHandler) => {
        callback = action as () => void
        return 1 as ReturnType<typeof setTimeout>
      }) as typeof setTimeout,
      clear: (() => {
        cleared = true
      }) as typeof clearTimeout,
    },
  )
  stop()
  callback?.()
  assert.equal(cleared, true)
  assert.deepEqual(shown, [])
})
