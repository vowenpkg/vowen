import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  openCodeMajorVersion,
  probeOpenCodeMajorVersion,
} from '../../../../../../.vowen/scripts/ai/balancer/opencode/version.mts'

test('openCodeMajorVersion parses supported v1 and v2 versions and rejects others', () => {
  assert.equal(openCodeMajorVersion('1.0.0'), 1)
  assert.equal(openCodeMajorVersion('v1.12.3'), 1)
  assert.equal(openCodeMajorVersion('opencode v2.0.8'), 2)
  assert.equal(
    openCodeMajorVersion('\u001b[32m  opencode 2.4.1  \u001b[0m\n'),
    2,
  )

  for (const bad of [
    '',
    'opencode',
    '0.9.9',
    '3.0.0',
    'v2.0',
    '2.0.2-extra',
    'opencode 2.0.2+build.1',
  ]) {
    assert.throws(
      () => openCodeMajorVersion(bad),
      /OpenCode version unavailable\. Where: ai-balancer launch\./,
    )
  }
})

test('probeOpenCodeMajorVersion executes --version and validates exit code and output', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-opencode-version-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const writeFakeBin = (name: string, body: string) => {
    const binPath = path.join(dir, name)
    writeFileSync(binPath, `#!/bin/sh\n${body}\n`)
    chmodSync(binPath, 0o755)
    return binPath
  }

  const v2Bin = writeFakeBin(
    'opencode-v2',
    'if [ "$1" != "--version" ]; then exit 2; fi\nprintf "opencode v2.0.8\\n"',
  )
  const v1Bin = writeFakeBin('opencode-v1', 'printf "1.5.0\\n"')
  const failBin = writeFakeBin(
    'opencode-fail',
    'printf "broken\\n" >&2\nexit 1',
  )
  const v3Bin = writeFakeBin('opencode-v3', 'printf "opencode v3.1.0\\n"')

  assert.equal(await probeOpenCodeMajorVersion(v2Bin, process.env), 2)
  assert.equal(
    await probeOpenCodeMajorVersion(v1Bin, process.env, { cwd: dir }),
    1,
  )

  await assert.rejects(
    () => probeOpenCodeMajorVersion(failBin, process.env),
    /OpenCode version probe failed\. Where: ai-balancer launch\./,
  )
  await assert.rejects(
    () => probeOpenCodeMajorVersion(v3Bin, process.env),
    /OpenCode version unavailable\. Where: ai-balancer launch\./,
  )
})
