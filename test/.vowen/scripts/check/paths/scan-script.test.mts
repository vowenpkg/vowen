import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  SCRIPT_HAND_BUILT_RE,
  scanScriptFile,
} from '../../../../../.vowen/scripts/check/paths/scan-script.mts'
import {
  clearFindings,
  getFindings,
} from '../../../../../.vowen/scripts/check/paths/state.mts'

test('SCRIPT_HAND_BUILT_RE matches canonical hand-built script path shapes', () => {
  SCRIPT_HAND_BUILT_RE.lastIndex = 0
  assert.ok(SCRIPT_HAND_BUILT_RE.test('build/$BUILD_MODE/linux-x64/out/Final'))
  SCRIPT_HAND_BUILT_RE.lastIndex = 0
  assert.ok(SCRIPT_HAND_BUILT_RE.test('build/${MODE}/${ARCH}/out/Stripped'))
  SCRIPT_HAND_BUILT_RE.lastIndex = 0
  assert.ok(SCRIPT_HAND_BUILT_RE.test('build/prod/darwin-arm64/out/Release'))
})

test('scanScriptFile handles missing files and flags repeated paths in shell scripts and cache ownership', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-scan-script-'))
  t.after(() => {
    clearFindings()
    rmSync(dir, { recursive: true, force: true })
  })
  clearFindings()

  scanScriptFile(dir, 'missing.sh')
  assert.equal(getFindings().length, 0)

  const rel = 'scripts/build.sh'
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
  writeFileSync(
    path.join(dir, rel),
    [
      '#!/usr/bin/env bash',
      '# build/prod/linux-x64/out/Final (comment ignored)',
      'cp build/prod/linux-x64/out/Final /tmp/a',
      'ls build/prod/linux-x64/out/Final',
      'echo build/dev/linux-x64/out/Stripped',
      'rm -rf .cache/unowned',
    ].join('\n'),
    'utf8',
  )

  scanScriptFile(dir, rel)
  const findings = getFindings()
  assert.equal(findings.length, 3)
  assert.equal(findings[0]?.rule, 'H')
  assert.equal(findings[0]?.line, 6)
  assert.equal(findings[1]?.rule, 'G')
  assert.equal(findings[1]?.line, 3)
  assert.equal(findings[2]?.rule, 'G')
  assert.equal(findings[2]?.line, 4)
})

test('scanScriptFile scopes Dockerfile stages separately across FROM boundaries', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-scan-docker-'))
  t.after(() => {
    clearFindings()
    rmSync(dir, { recursive: true, force: true })
  })
  clearFindings()

  const dockerfileRel = 'docker/Dockerfile.alpine'
  mkdirSync(path.dirname(path.join(dir, dockerfileRel)), { recursive: true })
  writeFileSync(
    path.join(dir, dockerfileRel),
    [
      'FROM alpine:3.20 AS builder',
      'RUN ls build/${MODE}/linux-x64/out/Final',
      'FROM alpine:3.20 AS runner',
      'COPY --from=builder build/${MODE}/linux-x64/out/Final /out/a',
      'RUN test -f build/${MODE}/linux-x64/out/Final',
    ].join('\n'),
    'utf8',
  )

  scanScriptFile(dir, dockerfileRel)
  const dockerFindings = getFindings()
  // Stage 1 has 1 occurrence (not flagged); stage 2 has 2 occurrences (both flagged).
  assert.equal(dockerFindings.length, 2)
  assert.deepEqual(
    dockerFindings.map(f => f.line),
    [4, 5],
  )

  clearFindings()
  const muslRel = 'docker/linux-x64.musl'
  writeFileSync(
    path.join(dir, muslRel),
    [
      'FROM alpine:3.20 AS s1',
      'RUN echo build/prod/linux-x64/out/Compressed',
      'FROM alpine:3.20 AS s2',
      'RUN echo build/prod/linux-x64/out/Compressed',
    ].join('\n'),
    'utf8',
  )
  scanScriptFile(dir, muslRel)
  assert.equal(getFindings().length, 0)
})
