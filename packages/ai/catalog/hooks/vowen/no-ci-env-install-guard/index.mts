#!/usr/bin/env node
// Claude Code PreToolUse hook — no-ci-env-install-guard.
//
// Blocks an inline `CI=true pnpm install` (or npm/yarn). Observed live: a
// recovery ran it and, under this vowen's global virtual store
// (virtualStoreType: global), the CI path skipped materializing the local
// node_modules links, so the @vowen scope came up absent and every .mts
// importing the lib threw ERR_MODULE_NOT_FOUND.
//
// `CI=true` is the Local-CI runner's flag (run-local-ci), set in the container
// environment, never as an inline prefix an agent types. Blocking the inline
// prefix on a package manager catches the footgun and leaves the runner alone.
//
// The judgment lives in `ci-shape.mts` (pure, unit-tested). This file only
// wires it to the tool call.

import { bashGuard, block, defineHook, runHook } from '../shared/guard.mts'
import { verdictLine } from '../shared/verdict.mts'
import { inlineCiOnPackageManager } from './ci-shape.mts'

export const check = bashGuard((command, payload) => {
  const offending = inlineCiOnPackageManager(command)
  if (!offending) {
    return undefined
  }

  void payload

  return block(
    verdictLine(
      'block',
      'no-ci-env-install-guard',
      `${offending} inline breaks the install: under virtualStoreType: global the CI path skips the local node_modules links and the @vowen scope goes missing. Drop the CI= prefix; that flag is the run-local-ci runner's, not a local install's\n`,
    ),
  )
})

export const hook = defineHook({
  bypass: ['ci-env-install'],
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
