import { spawn } from 'node-pty'
import { createTerminal } from '@termless/core'
import { createXtermBackend } from '@termless/xtermjs'
import { terminalSize } from './terminal-capture.mts'

export function spawnTermless({
  command = process.execPath,
  args,
  cols,
  rows,
  cwd,
  env = process.env,
}: {
  command?: string
  args: string[]
  cols?: number
  rows?: number
  cwd?: string
  env?: NodeJS.ProcessEnv
}) {
  const size = terminalSize(process.stdout)
  const width = cols ?? size.cols
  const height = rows ?? size.rows
  const term = createTerminal({
    backend: createXtermBackend(),
    cols: width,
    rows: height,
  })
  const child = spawn(command, args, {
    cols: width,
    rows: height,
    cwd,
    name: 'xterm-256color',
    env,
  })
  let output = ''
  const data = child.onData(chunk => {
    output += chunk
    term.feed(chunk)
  })
  const exited = new Promise<number>(resolve =>
    child.onExit(event => resolve(event.exitCode)),
  )
  return {
    child,
    term,
    get output() {
      return output
    },
    exited,
    async close() {
      data.dispose()
      child.kill()
      await term.close()
    },
  }
}
