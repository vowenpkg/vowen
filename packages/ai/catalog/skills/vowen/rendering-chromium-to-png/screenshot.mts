#!/usr/bin/env node
/*
 * @file Render a page to a PNG so an agent
 *   can SEE it — open the PNG with the Read tool and the rendered pixels go
 *   into context, catching layout / color / empty-state / render-throw bugs
 *   that code-reading misses. Pairs with the vowen "verify rendered output
 *   before commit" discipline (docs/vowen/agents.md/judgment-and-self-evaluation.md)
 *   — it's the HOW behind that rule. Technique + caveats:
 *   `.claude/skills/vowen/_shared/visual-verify.md`.
 *
 *   Page mode (default) — render any URL or local file:
 *     node screenshot.mts <url|file> [--out p.png] [--width 580]
 *       [--height 0=full] [--theme dark|light] [--wait 2500] [--full]
 *       [--wait-for 'text=Ready'|'.selector']
 *       [--steps flow.json]
 *
 *   Session support:
 *   - `--steps <file>`: a JSON array of steps run before the capture, for
 *     flows that need driving first (log in, dismiss a dialog, navigate on):
 *       [{"goto": url}, {"click": "text=Sign in"|".selector"},
 *        {"fill": {"selector": "input[type=email]", "value": "a@b.c"}},
 *        {"press": "Enter"}, {"waitFor": "text=Ready"|".selector"},
 *        {"wait": 500}]
 *   - `--wait-for <selector>`: wait for a selector or `text=...` before
 *     capturing, instead of only sleeping --wait ms.
 *
 *   Browser: an isolated agent-browser CLI session. Browser setup is managed
 *   by `agent-browser install`.
 *
 *   Exit codes: 0 — PNG written, path printed; 1 — render / launch failed.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

import { errorMessage } from '../../../../../../.vowen/scripts/errors/message.mts'
import { getDefaultLogger } from '../_shared/scripts/runtime.mts'
import { openScratchRenderer } from '../../../../../../.vowen/scripts/ai/browser/scratch-renderer.mts'
import type { ScratchRendererPage } from '../../../../../../.vowen/scripts/ai/browser/scratch-renderer.mts'

import { isMainModule } from '../../../../../../.vowen/scripts/process/is-main-module.mts'

const logger = getDefaultLogger()

// Normalize a target into a navigable URL: pass http(s)
// through; treat anything else as a local path → file:// URL.
export function toUrl(target: string): string {
  // Matches http://, https://, or file:// URL schemes.
  if (/^(?:file|https?):/.test(target)) {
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

async function runSteps(
  page: ScratchRendererPage,
  steps: FlowStep[],
): Promise<void> {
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
        await page.waitForText(target.slice('text='.length))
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

async function waitForTarget(
  page: ScratchRendererPage,
  target: string,
): Promise<void> {
  if (target.startsWith('text=')) {
    await page.waitForText(target.slice('text='.length))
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
  page: ScratchRendererPage,
  settings: CaptureSettings,
): Promise<void> {
  if (settings.waitFor) {
    await waitForTarget(page, settings.waitFor)
    return
  }
  await page.waitForTimeout(settings.waitMs)
}

/**
 * Capture a URL or local file.
 * A failed flow still writes a `.failed.png`, because whatever rendered is
 * the best debugging evidence available.
 */
async function capturePageTarget(config: {
  settings: CaptureSettings
  target: string
}): Promise<void> {
  const { settings, target } = config
  const session = await openScratchRenderer({
    headless: true,
    theme: settings.theme,
  })
  const { page } = session
  try {
    await page.setViewportSize({
      width: settings.width,
      height: settings.height || 900,
    })
    await page.goto(toUrl(target))
    await runSteps(page, settings.steps)
    await settlePage(page, settings)
    await page.screenshot({
      path: settings.out,
      fullPage: settings.full || settings.height === 0,
    })
    logger.success(`Wrote ${settings.out}.`)
  } catch (e) {
    await page
      .screenshot({ path: `${settings.out}.failed.png`, fullPage: true })
      .catch(() => undefined)
    throw e
  } finally {
    await session.close()
  }
}

export async function runScreenshot(
  args: string[] = process.argv.slice(2),
): Promise<void> {
  const { positionals, values } = parseArgs({
    args,
    options: {
      full: { type: 'boolean', default: false },
      height: { type: 'string' },
      out: { type: 'string' },
      steps: { type: 'string' },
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

  // Page mode: render a URL / local file.
  const target = positionals[0]
  if (!target) {
    logger.error(
      'Usage: screenshot.mts <url|file> [--out p.png] [--width 580] [--theme dark|light] [--wait ms] [--full] [--wait-for sel] [--steps f]',
    )
    process.exitCode = 1
    return
  }

  await capturePageTarget({
    settings,
    target,
  })
}

if (isMainModule(import.meta.url)) {
  runScreenshot().catch((e: unknown) => {
    logger.error(`screenshot failed: ${errorMessage(e)}`)
    process.exitCode = 1
  })
}
