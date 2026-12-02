import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import process from 'node:process'

import { nodeModulesBinPath } from '../../paths.mts'

export interface ScratchRendererOptions {
  headless?: boolean | undefined
  theme?: 'dark' | 'light' | undefined
}

export interface ScratchRendererPage {
  evaluate<T, A = undefined>(
    fn: ((arg: A) => T) | (() => T) | string,
    arg?: A,
  ): Promise<T>
  goto(url: string): Promise<void>
  screenshot(options: { path: string; fullPage?: boolean }): Promise<void>
  setViewportSize(size: { width: number; height: number }): Promise<void>
  waitForTimeout(ms: number): Promise<void>
  locator(selector: string): ScratchLocator
  keyboard: { press(key: string): Promise<void> }
  click(selector: string): Promise<void>
  fill(selector: string, value: string): Promise<void>
  waitForSelector(selector: string): Promise<void>
  waitForText(text: string): Promise<void>
}

export interface ScratchLocator {
  first(): ScratchLocator
  boundingBox(): Promise<{
    x: number
    y: number
    width: number
    height: number
  } | null>
  click(): Promise<void>
  check(): Promise<void>
}

export interface ScratchRendererSession {
  close: () => Promise<void>
  page: ScratchRendererPage
}

function cli(session: string, args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      nodeModulesBinPath('agent-browser'),
      ['--session', session, ...args],
      {
        env: process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    )
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    child.stdout.on('data', chunk => stdout.push(Buffer.from(chunk)))
    child.stderr.on('data', chunk => stderr.push(Buffer.from(chunk)))
    child.once('error', reject)
    child.once('close', code => {
      const out = Buffer.concat(stdout).toString('utf8').trim()
      if (code !== 0) {
        reject(
          new Error(
            Buffer.concat(stderr).toString('utf8').trim() ||
              `agent-browser exited ${code}`,
          ),
        )
      } else {
        resolve(out)
      }
    })
    if (input !== undefined) {
      child.stdin.end(input)
    } else {
      child.stdin.end()
    }
  })
}

async function evaluate<T>(
  session: string,
  fn: ((arg: never) => T) | (() => T) | string,
  arg?: unknown,
): Promise<T> {
  const source =
    typeof fn === 'string'
      ? fn
      : `(${fn.toString()})(${arg === undefined ? '' : JSON.stringify(arg)})`
  const result = await cli(session, ['eval', '--stdin'], source)
  try {
    return JSON.parse(result) as T
  } catch {
    return result as T
  }
}

export async function openScratchRenderer(
  options?: ScratchRendererOptions,
): Promise<ScratchRendererSession> {
  const session = `vowen-render-${randomUUID()}`
  const prefix = [
    ...(options?.headless === false ? ['--headed'] : []),
    ...(options?.theme ? ['--color-scheme', options.theme] : []),
  ]
  const run = (args: string[], input?: string) =>
    cli(session, [...prefix, ...args], input)
  const locator = (selector: string): ScratchLocator => ({
    first: () => locator(selector),
    boundingBox: () =>
      evaluate<{ x: number; y: number; width: number; height: number } | null>(
        session,
        `(sel => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null })(${JSON.stringify(selector)})`,
      ),
    click: async () => {
      await run(['click', selector])
    },
    check: async () => {
      await run(['check', selector])
    },
  })
  const page: ScratchRendererPage = {
    evaluate: <T, A>(fn: ((arg: A) => T) | (() => T) | string, arg?: A) =>
      evaluate<T>(session, fn as ((arg: never) => T) | string, arg),
    goto: async url => {
      await run(['open', url])
    },
    screenshot: async ({ path, fullPage }) => {
      await run(
        fullPage ? ['screenshot', '--full', path] : ['screenshot', path],
      )
    },
    setViewportSize: async ({ width, height }) => {
      await run(['set', 'viewport', String(width), String(height)])
    },
    waitForTimeout: async ms => {
      await run(['wait', String(ms)])
    },
    locator,
    keyboard: {
      press: async key => {
        await run(['press', key])
      },
    },
    click: async selector => {
      await run(['click', selector])
    },
    fill: async (selector, value) => {
      await run(['fill', selector, value])
    },
    waitForSelector: async selector => {
      await run(['wait', selector])
    },
    waitForText: async text => {
      await run(['wait', '--text', text])
    },
  }
  return {
    page,
    close: async () => {
      await run(['close']).catch(() => undefined)
    },
  }
}
