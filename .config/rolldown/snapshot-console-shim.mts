import { format } from 'node:util'
import process from 'node:process'

interface ConsoleOptions {
  stdout?: NodeJS.WritableStream
  stderr?: NodeJS.WritableStream
}

/**
 * Minimal Console replacement for modules loaded after V8 snapshot restore.
 */
export class Console {
  readonly #stdout: NodeJS.WritableStream
  readonly #stderr: NodeJS.WritableStream
  readonly #useGlobal: boolean
  readonly #counts = new Map<string, number>()
  readonly #timers = new Map<string, bigint>()
  #indent = ''

  constructor(options: ConsoleOptions = {}) {
    this.#stdout = options.stdout ?? process.stdout
    this.#stderr = options.stderr ?? process.stderr
    this.#useGlobal =
      this.#stdout === process.stdout && this.#stderr === process.stderr
  }

  log(...args: unknown[]): void {
    this.#call('log', this.#stdout, args)
  }

  info(...args: unknown[]): void {
    this.#call('info', this.#stdout, args)
  }

  debug(...args: unknown[]): void {
    this.#call('debug', this.#stdout, args)
  }

  error(...args: unknown[]): void {
    this.#call('error', this.#stderr, args)
  }

  warn(...args: unknown[]): void {
    this.#call('warn', this.#stderr, args)
  }

  dir(...args: unknown[]): void {
    this.#call('dir', this.#stdout, args)
  }

  dirxml(...args: unknown[]): void {
    this.#call('dirxml', this.#stdout, args)
  }

  table(...args: unknown[]): void {
    this.#call('table', this.#stdout, args)
  }

  trace(...args: unknown[]): void {
    this.#call('trace', this.#stderr, args)
  }

  assert(condition?: boolean, ...args: unknown[]): void {
    this.#call('assert', this.#stderr, [condition, ...args])
  }

  group(...args: unknown[]): void {
    if (this.#useGlobal) globalThis.console.group(...args)
    else if (args.length) this.#write(this.#stdout, args)
    this.#indent += '  '
  }

  groupCollapsed(...args: unknown[]): void {
    this.group(...args)
  }

  groupEnd(): void {
    if (this.#useGlobal) globalThis.console.groupEnd()
    else this.#indent = this.#indent.slice(0, -2)
  }

  clear(): void {
    if (this.#useGlobal) globalThis.console.clear()
    else if (this.#stdout.isTTY) this.#stdout.write('\u001b[1;1H\u001b[0J')
  }

  count(label = 'default'): void {
    if (this.#useGlobal) globalThis.console.count(label)
    else {
      const count = (this.#counts.get(label) ?? 0) + 1
      this.#counts.set(label, count)
      this.#write(this.#stdout, [`${label}: ${count}`])
    }
  }

  countReset(label = 'default'): void {
    if (this.#useGlobal) globalThis.console.countReset(label)
    else this.#counts.delete(label)
  }

  time(label = 'default'): void {
    if (this.#useGlobal) globalThis.console.time(label)
    else this.#timers.set(label, process.hrtime.bigint())
  }

  timeLog(label = 'default', ...args: unknown[]): void {
    if (this.#useGlobal) globalThis.console.timeLog(label, ...args)
    else {
      const start = this.#timers.get(label)
      if (start !== undefined) {
        this.#write(this.#stdout, [
          `${label}: ${Number(process.hrtime.bigint() - start) / 1e6}ms`,
          ...args,
        ])
      }
    }
  }

  timeEnd(label = 'default'): void {
    if (this.#useGlobal) globalThis.console.timeEnd(label)
    else {
      const start = this.#timers.get(label)
      if (start !== undefined) {
        this.#timers.delete(label)
        this.#write(this.#stdout, [
          `${label}: ${Number(process.hrtime.bigint() - start) / 1e6}ms`,
        ])
      }
    }
  }

  #call(
    method: keyof Console,
    stream: NodeJS.WritableStream,
    args: unknown[],
  ): void {
    if (this.#useGlobal && method in globalThis.console) {
      const consoleMethod = globalThis.console[method as keyof Console]
      if (typeof consoleMethod === 'function') {
        consoleMethod.apply(globalThis.console, args)
        return
      }
    }
    this.#write(stream, args)
  }

  #write(stream: NodeJS.WritableStream, args: unknown[]): void {
    stream.write(`${this.#indent}${format(...args)}\n`)
  }
}
