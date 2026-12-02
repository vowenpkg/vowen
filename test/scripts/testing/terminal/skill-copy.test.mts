import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const copied = new URL(
  '../../../../packages/ai/catalog/skills/vowen/testing-terminal-interfaces/references/',
  import.meta.url,
)
const files = [
  ['terminal-capture.mts', '../../../../scripts/testing/terminal/capture.mts'],
  ['terminal-pty.mts', '../../../../scripts/testing/terminal/pty.mts'],
]

test('terminal testing skill distributes the current helper implementations', () => {
  for (const [name, sourcePath] of files) {
    assert.equal(
      readFileSync(new URL(name, copied), 'utf8'),
      readFileSync(new URL(sourcePath, import.meta.url), 'utf8').replace(
        "from './capture.mts'",
        "from './terminal-capture.mts'",
      ),
      name,
    )
  }
})

test('terminal testing skill distributes starter tests with project-relative imports', () => {
  const cases = [
    [
      'terminal-capture.test.mts',
      '../../../../test/scripts/testing/terminal/capture.test.mts',
      "from '../../../../scripts/testing/terminal/capture.mts'",
      "from './terminal-capture.mts'",
    ],
    [
      'terminal-pty.test.mts',
      '../../../../test/scripts/testing/terminal/pty.test.mts',
      "from '../../../../scripts/testing/terminal/pty.mts'",
      "from './terminal-pty.mts'",
    ],
  ]
  for (const [name, sourcePath, sourceImport, copiedImport] of cases) {
    assert.equal(
      readFileSync(new URL(name, copied), 'utf8'),
      readFileSync(new URL(sourcePath, import.meta.url), 'utf8').replace(
        sourceImport,
        copiedImport,
      ),
      name,
    )
  }
})
