#!/usr/bin/env node
/*
 * @file Render a page, or a real Chrome extension popup, to a PNG so an agent
 *   can SEE it — open the PNG with the Read tool and the rendered pixels go
 *   into context, catching layout / color / empty-state / render-throw bugs
 *   that code-reading misses. Pairs with the keel "verify rendered output
 *   before commit" discipline (docs/vowen/agents.md/judgment-and-self-evaluation.md)
 *   — it's the HOW behind that rule. Technique + caveats:
 *   `.claude/skills/vowen/_shared/visual-verify.md`.
 *
 *   Page mode (default) — render any URL or local file:
 *     node screenshot.mts <url|file> [--out p.png] [--width 580]
 *       [--height 0=full] [--theme dark|light] [--wait 2500] [--full]
 *       [--wait-for 'text=Ready'|'.selector'] [--storage-state session.json]
 *       [--steps flow.json]
 *
 *   Extension mode — load an unpacked MV3 extension with its REAL chrome.*
 *   powers, then screenshot a page inside it, the popup by default:
 *     node screenshot.mts --extension <unpacked-dir> [--page popup.html]
 *       [--out p.png] [--width 580] [--wait 2500] [--theme dark|light]
 *   Uses `channel: 'chromium'` — the documented way to run extensions in
 *   headless Chromium (plain headless silently ignores --load-extension).
 *
 *   Session support:
 *   - `--storage-state <file>`: a Playwright storageState JSON (cookies +
 *     origins) reused as the capture context — gated pages without re-login.
 *   - `--steps <file>`: a JSON array of steps run before the capture, for
 *     flows that need driving first (log in, dismiss a dialog, navigate on):
 *       [{"goto": url}, {"click": "text=Sign in"|".selector"},
 *        {"fill": {"selector": "input[type=email]", "value": "a@b.c"}},
 *        {"press": "Enter"}, {"waitFor": "text=Ready"|".selector"},
 *        {"wait": 500}]
 *   - `--wait-for <selector>`: wait for a selector or `text=...` before
 *     capturing, instead of only sleeping --wait ms.
 *
 *   Browser: playwright-core's bundled Chromium (a keel devDep). If the
 *   browser binary is missing, run `node_modules/.bin/playwright install chromium`.
 *
 *   Exit codes: 0 — PNG written, path printed; 1 — render / launch failed.
 */

import { mkdtempSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

import { errorMessage } from '../../../../scripts/vowen/errors/message.mts'
import { getDefaultLogger } from '../_shared/scripts/runtime.mts'
import { safeDelete } from '../_shared/scripts/safe-delete.mts'

import { chromium } from 'playwright-core'

import { isMainModule } from '../../../../scripts/vowen/process/is-main-module.mts'

import type { Browser, BrowserContext, Page } from 'playwright-core'

const logger = getDefaultLogger()

// Normalize a target into a navigable URL: pass http(s)/chrome-extension
// through; treat anything else as a local path → file:// URL.
export function toUrl(target: string): string {
  // Matches http://, https://, file://, or chrome-extension:// URL schemes.
  if (/^(?:chrome-extension|file|https?):/.test(target)) {
    return target
  }
  return pathToFileURL(path.resolve(target)).href
}

function parsePositiveInt(
  value: string | undefined,
  fallback: number,
  flag: string,
): number {
  const n = Number(value ?? fallback)
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(
      `--${flag} must be a non-negative number, got ${JSON.stringify(value)}`,
    )
  }
  return n
}

interface StepGoto {
  goto: string
}
interface StepClick {
  click: string
}
interface StepFill {
  fill: { selector: string; value: string }
}
interface StepPress {
  press: string
}
interface StepWaitFor {
  waitFor: string
}
interface StepWait {
  wait: number
}
type FlowStep =
  | StepGoto
  | StepClick
  | StepFill
  | StepPress
  | StepWaitFor
  | StepWait

function readSteps(file: string): FlowStep[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    throw new Error(
      `--steps file could not be read as JSON: ${file} (${errorMessage(e)})`,
    )
  }
  if (!Array.isArray(parsed)) {
    throw new Error(
      `--steps file must hold a JSON array of steps, got ${typeof parsed}`,
    )
  }
  return parsed as FlowStep[]
}

function stepTarget(
  step: { click?: string | undefined; waitFor?: string | undefined },
  kind: 'click' | 'waitFor',
): string {
  const target = kind === 'click' ? step.click : step.waitFor
  if (typeof target !== 'string' || target.length === 0) {
    throw new Error(
      `step ${JSON.stringify(step)} needs a non-empty ${kind} target`,
    )
  }
  return target
}

async function runSteps(page: Page, steps: FlowStep[]): Promise<void> {
  for (let i = 0, { length } = steps; i < length; i += 1) {
    const step = steps[i]!
    if ('goto' in step && typeof step.goto === 'string') {
      await page.goto(toUrl(step.goto), { waitUntil: 'load' })
    } else if ('click' in step) {
      await page.click(stepTarget(step, 'click'))
    } else if ('fill' in step) {
      const fill = step.fill
      if (
        !fill ||
        typeof fill.selector !== 'string' ||
        typeof fill.value !== 'string'
      ) {
        throw new Error(
          `fill step needs {selector, value} strings, got ${JSON.stringify(step)}`,
        )
      }
      await page.fill(fill.selector, fill.value)
    } else if ('press' in step && typeof step.press === 'string') {
      await page.keyboard.press(step.press)
    } else if ('waitFor' in step) {
      const target = stepTarget(step, 'waitFor')
      if (target.startsWith('text=')) {
        await page
          .getByText(target.slice('text='.length), { exact: false })
          .first()
          .waitFor()
      } else {
        await page.waitForSelector(target)
      }
    } else if ('wait' in step && typeof step.wait === 'number') {
      await page.waitForTimeout(step.wait)
    } else {
      throw new Error(`unknown step shape: ${JSON.stringify(step)}`)
    }
  }
}

async function waitForTarget(page: Page, target: string): Promise<void> {
  if (target.startsWith('text=')) {
    await page
      .getByText(target.slice('text='.length), { exact: false })
      .first()
      .waitFor()
  } else {
    await page.waitForSelector(target)
  }
}

/**
 * The capture settings both modes share, resolved from argv before dispatch.
 *
 * `height` 0 means "let the viewport default to 900 and capture full-page",
 * which is why the two modes read it rather than a pre-clamped value.
 */
interface CaptureSettings {
  readonly full: boolean
  readonly height: number
  readonly out: string
  readonly steps: FlowStep[]
  readonly theme: 'dark' | 'light'
  readonly waitFor: string | undefined
  readonly waitMs: number
  readonly width: number
}

/**
 * Wait for the flow's own signal when it named one, else sleep the budget.
 */
async function settlePage(
  page: Page,
  settings: CaptureSettings,
): Promise<void> {
  if (settings.waitFor) {
    await waitForTarget(page, settings.waitFor)
    return
  }
  await page.waitForTimeout(settings.waitMs)
}

/**
 * Capture a page of an unpacked extension, loaded with real extension powers.
 *
 * A persistent context is required: the `chromium` channel is what lets an
 * extension load headless. The extension id is read off its background service
 * worker, so a manifest that registers none cannot be captured at all.
 */
async function captureExtensionPopup(config: {
  extensionDir: string
  pageRel: string
  settings: CaptureSettings
}): Promise<void> {
  const { extensionDir, pageRel, settings } = {
    __proto__: null,
    ...config,
  } as typeof config
  const userDataDir = mkdtempSync(path.join(os.tmpdir(), 'keel-shot-'))
  const extDir = path.resolve(extensionDir)
  let ctx: BrowserContext | undefined
  try {
    ctx = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      colorScheme: settings.theme,
      viewport: { width: settings.width, height: settings.height || 900 },
      args: [
        `--disable-extensions-except=${extDir}`,
        `--load-extension=${extDir}`,
      ],
    })
    let { 0: sw } = ctx.serviceWorkers()
    if (!sw) {
      sw = await ctx
        .waitForEvent('serviceworker', { timeout: 12_000 })
        .catch(() => undefined)
    }
    if (!sw) {
      logger.error(
        'Extension did not register a background service worker — check the manifest (manifest_version 3, background.service_worker) and that dist/ is built.',
      )
      process.exitCode = 1
      return
    }
    const extId = sw.url().split('/')[2]
    if (!extId) {
      throw new Error(
        `could not parse an extension id out of the service worker url ${sw.url()}`,
      )
    }
    const target = `chrome-extension://${extId}/${pageRel}`
    const page = await ctx.newPage()
    await page.goto(target, { waitUntil: 'load' })
    await runSteps(page, settings.steps)
    await settlePage(page, settings)
    await page.screenshot({ path: settings.out, fullPage: settings.full })
    logger.success(
      `Wrote ${settings.out} (extension ${extId}, page ${pageRel}).`,
    )
  } finally {
    try {
      await ctx?.close()
    } finally {
      await safeDelete(userDataDir, os.tmpdir())
    }
  }
}

/**
 * Capture a URL or local file.
 *
 * A saved storage state carries the capture into gated pages without a fresh
 * profile or a re-login, and needs a normal browser context; without one a
 * throwaway persistent profile is enough. A failed flow still writes a
 * `.failed.png`, because whatever rendered is the best debugging evidence
 * available.
 */
async function capturePageTarget(config: {
  settings: CaptureSettings
  storageStatePath: string | undefined
  target: string
}): Promise<void> {
  const { settings, storageStatePath, target } = {
    __proto__: null,
    ...config,
  } as typeof config
  let browser: Browser | undefined
  let ctx: BrowserContext | undefined
  let userDataDir: string | undefined
  try {
    if (storageStatePath) {
      browser = await chromium.launch({ channel: 'chromium' })
      ctx = await browser.newContext({
        colorScheme: settings.theme,
        storageState: path.resolve(storageStatePath),
        viewport: { width: settings.width, height: settings.height || 900 },
      })
    } else {
      userDataDir = mkdtempSync(path.join(os.tmpdir(), 'keel-shot-'))
      ctx = await chromium.launchPersistentContext(userDataDir, {
        channel: 'chromium',
        colorScheme: settings.theme,
        viewport: { width: settings.width, height: settings.height || 900 },
      })
    }
    const page = await ctx.newPage()
    try {
      await page.goto(toUrl(target), { waitUntil: 'load' })
      await runSteps(page, settings.steps)
      await settlePage(page, settings)
      await page.screenshot({
        path: settings.out,
        fullPage: settings.full || settings.height === 0,
      })
    } catch (e) {
      await page
        .screenshot({ path: `${settings.out}.failed.png`, fullPage: true })
        .catch(() => undefined)
      throw e
    }
    logger.success(`Wrote ${settings.out}.`)
  } finally {
    try {
      await ctx?.close()
    } finally {
      try {
        await browser?.close()
      } finally {
        if (userDataDir) {
          await safeDelete(userDataDir, os.tmpdir())
        }
      }
    }
  }
}

export async function runScreenshot(
  args: string[] = process.argv.slice(2),
): Promise<void> {
  const { positionals, values } = parseArgs({
    args,
    options: {
      extension: { type: 'string' },
      full: { type: 'boolean', default: false },
      height: { type: 'string' },
      out: { type: 'string' },
      page: { type: 'string' },
      steps: { type: 'string' },
      'storage-state': { type: 'string' },
      theme: { type: 'string' },
      wait: { type: 'string' },
      'wait-for': { type: 'string' },
      width: { type: 'string' },
    },
    allowPositionals: true,
    strict: true,
  })

  const width = parsePositiveInt(values.width, 580, 'width')
  const height = parsePositiveInt(values.height, 0, 'height')
  const waitMs = parsePositiveInt(values.wait, 2500, 'wait')
  const out = path.resolve(values.out ?? 'screenshot.png')
  const theme = values.theme ?? 'dark'
  if (theme !== 'dark' && theme !== 'light') {
    throw new Error(
      `--theme must be dark or light, got ${JSON.stringify(values.theme)}`,
    )
  }
  const steps = values.steps ? readSteps(path.resolve(values.steps)) : []

  const settings: CaptureSettings = {
    full: values.full === true,
    height,
    out,
    steps,
    theme,
    waitFor: values['wait-for'],
    waitMs,
    width,
  }

  // Extension mode: load the unpacked dir with real extension powers.
  if (values.extension) {
    await captureExtensionPopup({
      extensionDir: values.extension,
      pageRel: values.page ?? 'popup.html',
      settings,
    })
    return
  }

  // Page mode: render a URL / local file.
  const target = positionals[0]
  if (!target) {
    logger.error(
      'Usage: screenshot.mts <url|file> [--out p.png] [--width 580] [--theme dark|light] [--wait ms] [--full] [--wait-for sel] [--storage-state f] [--steps f]',
    )
    logger.error(
      'or: screenshot.mts --extension <unpacked-dir> [--page popup.html] [...]',
    )
    process.exitCode = 1
    return
  }

  await capturePageTarget({
    settings,
    storageStatePath: values['storage-state'],
    target,
  })
}

if (isMainModule(import.meta.url)) {
  runScreenshot().catch((e: unknown) => {
    logger.error(`screenshot failed: ${errorMessage(e)}`)
    process.exitCode = 1
  })
}
