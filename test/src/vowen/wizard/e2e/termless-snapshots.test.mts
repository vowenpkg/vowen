import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { spawn } from 'node-pty'
import { createTerminal } from '@termless/core'
import { createXtermBackend } from '@termless/xtermjs'
import {
  captureFrame,
  staticSvg,
  animatedSvg,
  terminalSize,
} from '../../../../../scripts/testing/terminal/capture.mts'
import { spawnTermless } from '../../../../../scripts/testing/terminal/pty.mts'

const detected = terminalSize()
const cases = [
  [80, 24, false],
  [100, 30, false],
  [120, 40, false],
  [100, 30, true],
  [detected.cols, detected.rows, false],
] as const
const uniqueCases = cases.filter(
  (item, index) =>
    cases.findIndex(other => other.join() === item.join()) === index,
)

function assertWizardColors(term, cols, rows, states) {
  let blueCells = 0
  const observed = new Set<string>()
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const fg = term.cell(y, x).fg
      if (fg) {
        observed.add([fg.r, fg.g, fg.b].join(','))
      }
      if (
        fg &&
        typeof fg === 'object' &&
        fg.r === 66 &&
        fg.g === 133 &&
        fg.b === 244
      ) {
        blueCells++
      }
    }
  }
  assert.ok(blueCells > 0, 'neutral items use the NWSAPI blue palette')
  if (states) {
    for (const color of ['251,188,5', '66,133,244']) {
      assert.ok(observed.has(color), 'missing semantic color: ' + color)
    }
  }
}

for (const [cols, rows, states] of uniqueCases) {
  test(
    `PTY setup has styled cells and cancels cleanly at ${cols}x${rows}${states ? ' with installed settings' : ''}`,
    { timeout: 15_000, skip: cols < 80 || rows < 24 },
    async t => {
      const term = createTerminal({ backend: createXtermBackend(), cols, rows })
      const child = spawn(
        process.execPath,
        [
          '--experimental-ffi',
          new URL('../pty-fixture.mts', import.meta.url).pathname,
          ...(states ? ['--states'] : []),
        ],
        {
          cols,
          rows,
          name: 'xterm-256color',
          env: {
            ...process.env,
            TERM: 'xterm-256color',
            COLORTERM: 'truecolor',
            VOWEN_WIZARD_ANIMATIONS: '0',
            NO_COLOR: undefined,
          },
        },
      )
      let output = ''
      const data = child.onData(chunk => {
        output += chunk
        term.feed(chunk)
      })
      const exited = new Promise<number>(resolve =>
        child.onExit(event => resolve(event.exitCode)),
      )
      try {
        await term.waitFor('Editor settings', 10_000)
        if (states) {
          child.write('\x1b[B')
          await delay(50)
          await term.waitFor('needs setup', 10_000)
        }
        await delay(50)
        assertWizardColors(term, cols, rows, states)
        const directory = new URL(
          '../../../../snapshots/termless/',
          import.meta.url,
        )
        mkdirSync(directory, { recursive: true })
        if (
          [
            [80, 24],
            [100, 30],
            [120, 40],
          ].some(([w, h]) => w === cols && h === rows)
        ) {
          t.assert.snapshot(staticSvg(captureFrame(term)))
        }
        writeFileSync(
          new URL(
            `setup-${cols}x${rows}${states ? '-states' : ''}.svg`,
            directory,
          ),
          staticSvg(captureFrame(term)),
        )
        const frames = [captureFrame(term)]
        child.write('\x1b[B')
        await delay(75)
        frames.push(captureFrame(term))
        child.write('\r')
        await delay(75)
        frames.push(captureFrame(term))
        writeFileSync(
          new URL(
            `setup-${cols}x${rows}${states ? '-states' : ''}-animated.svg`,
            directory,
          ),
          animatedSvg(frames),
        )
        if (states) {
          child.write('\x1b[B\x1b[B')
          await delay(75)
          child.write('\r')
          await delay(75)
          const customized = staticSvg(captureFrame(term))
          t.assert.snapshot(customized)
          writeFileSync(new URL('customize.svg', directory), customized)
        }
        child.write('q')
        assert.equal(await exited, 0)
        assert.match(output, /RESULT:null/)
      } finally {
        data.dispose()
        child.kill()
        await term.close()
      }
    },
  )
}

test('setup wizard cancels cleanly when the terminal becomes too small', async t => {
  const child = spawn(
    process.execPath,
    [
      '--experimental-ffi',
      new URL('../pty-fixture.mts', import.meta.url).pathname,
    ],
    {
      cols: 100,
      rows: 30,
      name: 'xterm-256color',
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        VOWEN_WIZARD_ANIMATIONS: '0',
      },
    },
  )
  let output = ''
  const data = child.onData(chunk => {
    output += chunk
  })
  const exited = new Promise<number>(resolve =>
    child.onExit(event => resolve(event.exitCode)),
  )
  t.after(() => {
    data.dispose()
    child.kill()
  })
  const deadline = Date.now() + 10_000
  while (!output.includes('Editor settings') && Date.now() < deadline) {
    await delay(10)
  }
  assert.match(output, /Editor settings/)
  child.resize(79, 24)
  assert.equal(await exited, 0)
  assert.match(output, /RESULT:null/)
})

test('PTY wizard customizes, enables the snapshot, cycles agents, and reviews', async t => {
  const cols = 100
  const rows = 30
  const session = spawnTermless({
    args: [
      '--experimental-ffi',
      new URL('../pty-fixture.mts', import.meta.url).pathname,
    ],
    cols,
    rows,
    env: {
      ...process.env,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      VOWEN_WIZARD_ANIMATIONS: '0',
      NO_COLOR: undefined,
    },
  })
  const { child, term, exited } = session
  try {
    await term.waitFor('Editor settings', 10_000)
    const frames = [captureFrame(term)]
    child.write('\x1b[B\x1b[B\x1b[B\x1b[B\x1b[B\x1b[B\r')
    await term.waitFor('Customize', 10_000)
    await delay(50)
    frames.push(captureFrame(term))
    child.write('\x1b[A\x1b[A\r')
    await term.waitFor('Cache hook startup', 10_000)
    await delay(50)
    frames.push(captureFrame(term))
    child.write('\x1b[A\r')
    await term.waitFor('Agent integration · claude', 10_000)
    await delay(50)
    frames.push(captureFrame(term))
    child.write('\x1b[B\x1b[B\r')
    await term.waitFor('GitHub coverage upload', 10_000)
    child.write('r')
    assert.equal(await exited, 0)
    const resultLine = session.output.match(/RESULT:(.*)/)?.[1]
    assert.ok(resultLine, session.output)
    assert.deepEqual(JSON.parse(resultLine), {
      ids: [
        'settings/editorconfig',
        'settings/quality',
        'hook/check',
        'coverage/github-code-quality',
      ],
      agent: 'claude',
      snapshot: true,
      githubCoverage: true,
    })
    t.assert.snapshot(staticSvg(frames[2]))
    const directory = new URL(
      '../../../../snapshots/termless/',
      import.meta.url,
    )
    writeFileSync(
      new URL('customize-flow.svg', directory),
      staticSvg(frames[2]),
    )
    writeFileSync(
      new URL('customize-flow-animated.svg', directory),
      animatedSvg(frames),
    )
  } finally {
    await session.close()
  }
})
