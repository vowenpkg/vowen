#!/usr/bin/env node
import { writeScriptStderr } from '../process/script-output.mts'

import {
  readerAddressIsPublic,
  readerPageUrl,
} from '../ai/bounded-reader/web/http.mts'
import { readerRobotsAllow } from '../ai/bounded-reader/web/robots.mts'
import { readerWorkerBody } from '../ai/bounded-reader/worker.mts'
import { READER_MAX_INPUT_BYTES } from '../ai/bounded-reader/types.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ReaderWorkerInput } from '../ai/bounded-reader/worker.mts'
import type { ScriptMeta } from '../process/main/run.mts'

export function readerWorkloadsAreBounded(): boolean {
  const input: ReaderWorkerInput = {
    provider: 'synthetic',
    model: 'example-reader',
    question: 'What value is exported?',
    sources: [
      {
        path: 'example.mts',
        content: 'export const value = 1',
        sha256: 'example-hash',
      },
    ],
  }
  const body = JSON.parse(readerWorkerBody(input)) as Record<string, unknown>
  const keys = Object.keys(body).toSorted()
  if (
    keys.join(',') !== 'max_tokens,messages,model,stream' ||
    body['stream'] !== false ||
    body['max_tokens'] !== 4096
  ) {
    return false
  }
  const messages = body['messages'] as Array<{ role: string; content: string }>
  if (
    messages.length !== 2 ||
    messages[0]?.role !== 'system' ||
    messages[1]?.role !== 'user'
  ) {
    return false
  }
  let rejected = 0
  for (const candidate of [
    { ...input, model: 'example-reader-free' },
    {
      ...input,
      sources: [
        { ...input.sources[0]!, content: 'x'.repeat(READER_MAX_INPUT_BYTES) },
      ],
    },
  ]) {
    try {
      readerWorkerBody(candidate)
    } catch {
      rejected += 1
    }
  }
  return rejected === 2 && readerWebPoliciesAreBounded()
}

export function readerWebPoliciesAreBounded(): boolean {
  let rejected = 0
  for (const url of [
    'http://example.com',
    'https://example.com:8443',
    'https://user:password@example.com',
  ]) {
    try {
      readerPageUrl(url)
    } catch {
      rejected += 1
    }
  }
  return (
    rejected === 3 &&
    !readerAddressIsPublic('127.0.0.1') &&
    !readerAddressIsPublic('::1') &&
    !readerAddressIsPublic('10.0.0.1') &&
    readerAddressIsPublic('8.8.8.8') &&
    !readerRobotsAllow(
      'User-agent: *\nDisallow: /private',
      'https://example.com/private',
    ) &&
    readerRobotsAllow(
      'User-agent: *\nDisallow: /private',
      'https://example.com/public',
    )
  )
}

export function main(): number {
  const passed = readerWorkloadsAreBounded()
  if (!passed) {
    writeScriptStderr(
      'Reader workload contract failed. Where: bounded-reader/worker.mts. Saw unsafe worker or webpage policy; wanted bounded input and public HTTPS with robots checks. Fix the reader contract.\n',
    )
  }
  return passed ? 0 : 1
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Verify that reader requests are bounded, tool-less, and reject training models.',
  help: 'Usage: node .vowen/scripts/check/reader-workloads-are-bounded.mts [--quiet]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
