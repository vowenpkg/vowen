import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ANSI_RESET,
  ansiBg,
  ansiFg,
  gaugeColor,
  hexToRgb,
  hslToRgb,
  IDENTITY_RAMP,
  mixRgb,
  mixVividRgb,
  paintGaugeBar,
  paintSolid,
  rgbToHsl,
  sampleRamp,
  WARM_FLOOR,
  WARM_RAMP,
} from '../../../../.vowen/scripts/balancer/gauge-ramp.mts'

test('hexToRgb parses #rrggbb and rejects malformed strings', () => {
  assert.deepEqual(hexToRgb('#5b8cff'), { b: 255, g: 140, r: 91 })
  assert.deepEqual(hexToRgb('#AABBCC'), { b: 204, g: 187, r: 170 })

  assert.throws(() => hexToRgb('5b8cff'), /Invalid gauge colour/)
  assert.throws(() => hexToRgb('#fff'), /Invalid gauge colour/)
  assert.throws(() => hexToRgb('#gggggg'), /Invalid gauge colour/)
})

test('mixRgb clamps t to [0, 1] and interpolates channels', () => {
  const from = { b: 0, g: 100, r: 200 }
  const to = { b: 200, g: 0, r: 100 }
  assert.deepEqual(mixRgb(from, to, -0.5), from)
  assert.deepEqual(mixRgb(from, to, 1.5), to)
  assert.deepEqual(mixRgb(from, to, 0.5), { b: 100, g: 50, r: 150 })
})

test('rgbToHsl and hslToRgb round-trip across greyscale and all hue sectors', () => {
  // Greyscale (delta === 0)
  assert.deepEqual(rgbToHsl({ b: 0, g: 0, r: 0 }), { h: 0, l: 0, s: 0 })
  assert.deepEqual(rgbToHsl({ b: 255, g: 255, r: 255 }), { h: 0, l: 1, s: 0 })
  const grey = rgbToHsl({ b: 128, g: 128, r: 128 })
  assert.equal(grey.h, 0)
  assert.equal(grey.s, 0)

  // max === r (g >= b and g < b), max === g, max === b
  const redOrange = rgbToHsl({ b: 0, g: 128, r: 255 })
  assert.ok(redOrange.h > 0 && redOrange.h < 60)
  const magentaRed = rgbToHsl({ b: 128, g: 0, r: 255 })
  assert.ok(magentaRed.h > 300 && magentaRed.h < 360)
  const green = rgbToHsl({ b: 0, g: 255, r: 0 })
  assert.equal(green.h, 120)
  const blue = rgbToHsl({ b: 255, g: 0, r: 0 })
  assert.equal(blue.h, 240)

  // All 6 hue sectors + negative / wraparound hue
  const hues = [15, 75, 135, 195, 255, 315, -45, 435]
  for (const h of hues) {
    const rgb = hslToRgb({ h, l: 0.5, s: 1 })
    assert.ok(rgb.r >= 0 && rgb.r <= 255)
    assert.ok(rgb.g >= 0 && rgb.g <= 255)
    assert.ok(rgb.b >= 0 && rgb.b <= 255)
  }
})

test('mixVividRgb lifts washed-out blends and preserves vivid blends', () => {
  const blue = hexToRgb('#5b8cff')
  const mustard = hexToRgb('#facc15')
  // Opposite sides of wheel pass near grey at t=0.5, so saturation is lifted
  const mid = mixVividRgb(blue, mustard, 0.5)
  const floor = Math.min(rgbToHsl(blue).s, rgbToHsl(mustard).s)
  assert.ok(rgbToHsl(mid).s >= floor - 0.02)

  // Endpoints remain vivid and are returned untouched by mixRgb
  assert.deepEqual(mixVividRgb(blue, mustard, 0), blue)
  assert.deepEqual(mixVividRgb(blue, mustard, 1), mustard)
})

test('sampleRamp handles empty, single-stop, and multi-stop ramps', () => {
  assert.throws(() => sampleRamp([], 0.5), /Empty colour ramp/)
  assert.deepEqual(sampleRamp(['#112233'], 0.5), { b: 51, g: 34, r: 17 })
  assert.deepEqual(sampleRamp(IDENTITY_RAMP, 0), hexToRgb(IDENTITY_RAMP[0]!))
  assert.deepEqual(sampleRamp(IDENTITY_RAMP, 1), hexToRgb(IDENTITY_RAMP[3]!))
  assert.deepEqual(sampleRamp(['#000000', '#ffffff'], 0.5), {
    b: 128,
    g: 128,
    r: 128,
  })
})

test('gaugeColor selects identity ramp when healthy/unmetered and blends warm below WARM_FLOOR', () => {
  assert.equal(WARM_FLOOR, 0.5)
  // Single gauge (total <= 1 -> step 0)
  assert.deepEqual(
    gaugeColor({ index: 0, remaining: undefined, total: 1 }),
    hexToRgb(IDENTITY_RAMP[0]!),
  )
  // Healthy gauge at end of cluster
  assert.deepEqual(
    gaugeColor({ index: 3, remaining: WARM_FLOOR, total: 4 }),
    hexToRgb(IDENTITY_RAMP[3]!),
  )
  // Empty gauge at step 0 lands on first warm stop
  assert.deepEqual(
    gaugeColor({ index: 0, remaining: 0, total: 4 }),
    mixVividRgb(hexToRgb(IDENTITY_RAMP[0]!), hexToRgb(WARM_RAMP[0]!), 1),
  )
  // Mid-drain gauge blends identity and warm
  const draining = gaugeColor({ index: 1, remaining: 0.25, total: 4 })
  assert.deepEqual(
    draining,
    mixVividRgb(
      sampleRamp(IDENTITY_RAMP, 1 / 3),
      sampleRamp(WARM_RAMP, 1 / 3),
      0.5,
    ),
  )
})

test('ansiFg, ansiBg, and paintSolid format 24-bit ANSI sequences', () => {
  const rgb = { b: 30, g: 20, r: 10 }
  assert.equal(ansiFg(rgb), '\u001B[38;2;10;20;30m')
  assert.equal(ansiBg(rgb), '\u001B[48;2;10;20;30m')
  assert.equal(ANSI_RESET, '\u001B[39m')
  assert.equal(paintSolid('ok', rgb), '\u001B[38;2;10;20;30mok\u001B[39m')
})

test('paintGaugeBar handles plain mode, truncation, unmetered pulses, and metered zones', () => {
  const rgb = { b: 255, g: 140, r: 91 }

  // Plain mode (color omitted or false), centered and truncated
  assert.equal(
    paintGaugeBar({ name: 'codex', remaining: 0.5, rgb }),
    '[ codex  ]',
  )
  assert.equal(
    paintGaugeBar({
      color: false,
      name: 'fireworks',
      remaining: 1,
      rgb,
      width: 6,
    }),
    '[firewo]',
  )

  // Unmetered with undefined, true, and false pulsePhase
  const unmeteredPlain = paintGaugeBar({
    color: true,
    name: 'codex',
    remaining: undefined,
    rgb,
  })
  const unmeteredBright = paintGaugeBar({
    color: true,
    name: 'codex',
    pulsePhase: true,
    remaining: undefined,
    rgb,
  })
  const unmeteredDim = paintGaugeBar({
    color: true,
    name: 'codex',
    pulsePhase: false,
    remaining: undefined,
    rgb,
  })
  assert.notEqual(unmeteredPlain, unmeteredBright)
  assert.notEqual(unmeteredBright, unmeteredDim)
  assert.ok(unmeteredPlain.includes('codex'))

  // Metered: dead zero (empty left pad, no fill, no transition)
  const zeroBar = paintGaugeBar({
    color: true,
    name: 'codex',
    remaining: 0,
    rgb,
  })
  assert.ok(
    zeroBar.startsWith(
      `[${ansiBg(mixRgb(rgb, { b: 255, g: 255, r: 255 }, 0.85))}`,
    ),
  )

  // Metered: 100% full (no transition, no empty zone)
  const fullBar = paintGaugeBar({
    color: true,
    name: 'codex',
    remaining: 1,
    rgb,
  })
  assert.ok(fullBar.includes(`${ansiFg(rgb)}codex`))
  assert.ok(
    !fullBar.includes(ansiBg(mixRgb(rgb, { b: 255, g: 255, r: 255 }, 0.35))),
  )

  // Metered: partial with transition cell (claude len 6, 0.57 -> 3.42 -> whole=3, trans='u', empty='de')
  const withTrans = paintGaugeBar({
    color: true,
    name: 'claude',
    remaining: 0.57,
    rgb,
  })
  assert.ok(withTrans.includes(`${ansiFg(rgb)}cla`))
  assert.ok(
    withTrans.includes(
      `${ansiBg(mixRgb(rgb, { b: 255, g: 255, r: 255 }, 0.35))}${ansiFg(rgb)}u`,
    ),
  )
  assert.ok(
    withTrans.includes(
      `${ansiBg(mixRgb(rgb, { b: 255, g: 255, r: 255 }, 0.85))}${ansiFg(rgb)}de`,
    ),
  )

  // Metered: partial without transition cell (claude len 6, 0.52 -> 3.12 -> whole=3, no trans, empty='ude')
  const noTrans = paintGaugeBar({
    color: true,
    name: 'claude',
    remaining: 0.52,
    rgb,
  })
  assert.ok(noTrans.includes(`${ansiFg(rgb)}cla`))
  assert.ok(
    !noTrans.includes(ansiBg(mixRgb(rgb, { b: 255, g: 255, r: 255 }, 0.35))),
  )
  assert.ok(
    noTrans.includes(
      `${ansiBg(mixRgb(rgb, { b: 255, g: 255, r: 255 }, 0.85))}${ansiFg(rgb)}ude`,
    ),
  )

  // Metered: transition at index 0 (fillZone === '') and at last index (emptyZone === '')
  const startTrans = paintGaugeBar({
    color: true,
    name: 'codex',
    remaining: 0.1,
    rgb,
  })
  assert.ok(
    startTrans.includes(
      `${ansiBg(mixRgb(rgb, { b: 255, g: 255, r: 255 }, 0.35))}${ansiFg(rgb)}c`,
    ),
  )
  assert.ok(
    startTrans.includes(
      `${ansiBg(mixRgb(rgb, { b: 255, g: 255, r: 255 }, 0.85))}${ansiFg(rgb)}odex`,
    ),
  )

  const endTrans = paintGaugeBar({
    color: true,
    name: 'codex',
    remaining: 0.9,
    rgb,
  })
  assert.ok(endTrans.includes(`${ansiFg(rgb)}code`))
  assert.ok(
    endTrans.includes(
      `${ansiBg(mixRgb(rgb, { b: 255, g: 255, r: 255 }, 0.35))}${ansiFg(rgb)}x`,
    ),
  )
})
