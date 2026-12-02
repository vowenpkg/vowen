import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnTermless } from '../../../../scripts/testing/terminal/pty.mts'

test('PTY helper captures process output in Termless and closes both resources', async () => {
  const session = spawnTermless({
    args: ['-e', "process.stdout.write('terminal helper ready')"],
    cols: 80,
    rows: 24,
    env: { ...process.env, TERM: 'xterm-256color', NO_COLOR: '1' },
  })
  try {
    await session.term.waitFor('terminal helper ready', 5000)
    assert.equal(await session.exited, 0)
    assert.match(session.output, /terminal helper ready/)
  } finally {
    await session.close()
  }
})
