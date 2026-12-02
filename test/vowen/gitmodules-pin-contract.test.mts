import assert from 'node:assert/strict'
import test from 'node:test'

import { findPinViolations } from '../../.vowen/scripts/check/gitmodules-are-version-sha-pinned.mts'
import {
  entriesMissingPinLabel,
  PIN_LABEL_RE,
} from '../../.vowen/scripts/git/modules-pin-contract.mts'

const sha = 'a'.repeat(40)
const digest = 'b'.repeat(64)

test('requires a v-prefixed version in the immediate submodule comment', () => {
  assert.equal(PIN_LABEL_RE.test('# lib-v1.2.3'), true)
  assert.equal(PIN_LABEL_RE.test('# lib-1.2.3'), false)
  assert.equal(PIN_LABEL_RE.test('# lib-main'), false)
  assert.deepEqual(
    entriesMissingPinLabel(`# lib-1.2.3\n[submodule "upstream/lib"]`).map(
      entry => entry.name,
    ),
    ['upstream/lib'],
  )
})

test('audits every submodule for a full commit SHA, v-version label, and archive hash', () => {
  const valid = `# lib-v1.2.3 sha256:${digest}\n[submodule "upstream/lib"]\n\tref = ${sha}\n\tpath = upstream/lib\n\turl = https://github.com/example/lib.git\n\tbranch = v1.2.3\n\tshallow = true\n`
  assert.deepEqual(findPinViolations(valid), [])
  const invalid = `# lib-1.2.3\n[submodule "upstream/lib"]\n\tref = abc123\n\tpath = upstream/lib\n\turl = https://github.com/example/lib.git\n`
  assert.deepEqual(findPinViolations(invalid)[0]?.problems, [
    'missing full 40-character commit SHA in `ref =`',
    'missing `# <slug>-v<version>` comment immediately above',
    'missing 64-character `sha256:` archive stamp',
  ])
})
