import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'

import { Logger, LOG_SYMBOLS } from '../../../.vowen/scripts/logger/logger.mts'
import { getDefaultLogger } from '../../../.vowen/scripts/logger/default.mts'

test('runtime logger imports resolve locally', async () => {
  const scriptsRoot = path.resolve('.vowen/scripts')
  const files: string[] = []
  async function collect(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        await collect(file)
      } else if (file.endsWith('.mts')) {
        files.push(file)
      }
    }
  }
  await collect(scriptsRoot)

  for (const file of files) {
    const source = await readFile(file, 'utf8')
    for (const match of source.matchAll(
      /^\s*import\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm,
    )) {
      const specifier = match[1]
      if (specifier.includes('/logger/')) {
        assert.ok(
          specifier.startsWith('.'),
          `${path.relative(scriptsRoot, file)} logger import is not relative`,
        )
        await import(path.resolve(path.dirname(file), specifier))
      }
    }
  }
})

test('default logger is a lazy shared singleton', () => {
  assert.equal(getDefaultLogger(), getDefaultLogger())
})

test('logger sends plain logs to stdout and status messages to stderr', () => {
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  let out = ''
  let err = ''
  stdout.setEncoding('utf8').on('data', chunk => {
    out += chunk
  })
  stderr.setEncoding('utf8').on('data', chunk => {
    err += chunk
  })
  const logger = new Logger({ stdout, stderr })

  assert.equal(logger.log('hello %s', 'world'), logger)
  logger.success('ready %d', 2).warn('careful').fail('broken')

  assert.equal(out, 'hello world\n')
  assert.equal(
    err,
    `${LOG_SYMBOLS.success} ready 2\n${LOG_SYMBOLS.warn} careful\n${LOG_SYMBOLS.fail} broken\n`,
  )
})

test('logger retains console formatting for objects and multiline writes', () => {
  const stdout = new PassThrough()
  stdout.setEncoding('utf8')
  let output = ''
  stdout.on('data', chunk => {
    output += chunk
  })
  const logger = new Logger({ stdout })
  logger.log({ answer: 42 })
  logger.write('tail')

  assert.match(output, /answer: 42/)
  assert.ok(output.endsWith('tail'))
})

test('clearLine routes by stream and uses the documented TTY fallback', () => {
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  stdout.setEncoding('utf8')
  stderr.setEncoding('utf8')
  let out = ''
  let err = ''
  stdout.on('data', chunk => {
    out += chunk
  })
  stderr.on('data', chunk => {
    err += chunk
  })
  const logger = new Logger({ stdout, stderr })

  logger.clearLine('stdout').clearLine()
  assert.equal(out, '\r\x1b[K')
  assert.equal(err, '\r\x1b[K')

  const calls: string[] = []
  const tty = new PassThrough() as PassThrough & {
    isTTY: boolean
    cursorTo: (column: number) => void
    clearLine: (direction: number) => void
  }
  tty.isTTY = true
  tty.cursorTo = column => calls.push(`cursor:${column}`)
  tty.clearLine = direction => calls.push(`clear:${direction}`)
  logger.clearLine(tty)
  assert.deepEqual(calls, ['cursor:0', 'clear:0'])
})
