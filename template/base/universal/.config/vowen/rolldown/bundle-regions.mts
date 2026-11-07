import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import type { Plugin } from 'rolldown'

export function normalizeBundleRegions(code: string): string {
  return code.replace(/^\/\/#region (.+)$/gm, (line, modulePath: string) => {
    const normalized = normalizePath(modulePath)
    const marker = '/node_modules/'
    const offset = normalized.lastIndexOf(marker)
    return offset < 0 ? line : `//#region ${normalized.slice(offset + 1)}`
  })
}

export function createBundleRegionsPlugin(): Plugin {
  return {
    name: 'bundle-regions',
    renderChunk(code) {
      return normalizeBundleRegions(code)
    },
  }
}
