import { mkdtemp } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { safeDelete } from '@fleet/lib-stable/fs/safe'
import { chromium } from 'playwright-core'
import type { BrowserContext, Page } from 'playwright-core'

export interface ScratchRendererOptions {
  headless?: boolean | undefined
  launch?:
    | ((profileDir: string, headless: boolean) => Promise<BrowserContext>)
    | undefined
}

export interface ScratchRendererSession {
  close: () => Promise<void>
  page: Page
}

export async function openScratchRenderer(
  options?: ScratchRendererOptions | undefined,
): Promise<ScratchRendererSession> {
  const { headless = true, launch } = {
    __proto__: null,
    ...options,
  } as ScratchRendererOptions
  const profileDir = await mkdtemp(path.join(os.tmpdir(), 'browser-scratch-'))
  let context: BrowserContext | undefined
  try {
    context = launch
      ? await launch(profileDir, headless)
      : await chromium.launchPersistentContext(profileDir, {
          channel: 'chrome',
          chromiumSandbox: true,
          headless,
        })
    const page = context.pages()[0] ?? (await context.newPage())
    return {
      close: async () => {
        try {
          await context?.close()
        } finally {
          await safeDelete(profileDir)
        }
      },
      page,
    }
  } catch (error) {
    await context?.close().catch(() => undefined)
    await safeDelete(profileDir)
    throw error
  }
}
