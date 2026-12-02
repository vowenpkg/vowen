import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  findAutofixOverlapViolations,
  loadAstGrepFixableRules,
  oxlintRuleIsFixable,
} from '../../../../.vowen/scripts/check/ai-handled-rules-are-not-autofixable.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/ai-handled-rules-are-not-autofixable.mts',
    import.meta.url,
  ),
)

describe('ai-handled-rules-are-not-autofixable', () => {
  it('detects ast-grep fixable rules, unexempted Oxlint fixable rules, and stale residue entries', t => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-autofix-overlap-'))
    t.after(() => rmSync(tmp, { force: true, recursive: true }))

    mkdirSync(path.join(tmp, '.config/ast-grep/rules'), { recursive: true })
    writeFileSync(
      path.join(tmp, '.config/ast-grep/rules/prefer-node-protocol.yml'),
      "id: prefer-node-protocol\nlanguage: TypeScript\nfix: 'node:$MOD'\n",
    )
    writeFileSync(
      path.join(tmp, '.config/ast-grep/rules/no-eval-call.yml'),
      'id: no-eval-call\nlanguage: TypeScript\n',
    )

    const astRules = loadAstGrepFixableRules(tmp)
    assert.equal(
      astRules.get('vowen/prefer-node-builtin-imports'),
      '.config/ast-grep/rules/prefer-node-protocol.yml',
    )
    assert.equal(astRules.has('vowen/no-eval-call'), false)

    const fixableDir = path.join(tmp, '.config/oxlint-plugin/vowen/auto-rule')
    const partialDir = path.join(
      tmp,
      '.config/oxlint-plugin/vowen/partial-rule',
    )
    const manualDir = path.join(tmp, '.config/oxlint-plugin/vowen/manual-rule')
    mkdirSync(fixableDir, { recursive: true })
    mkdirSync(partialDir, { recursive: true })
    mkdirSync(manualDir, { recursive: true })
    writeFileSync(
      path.join(fixableDir, 'index.mts'),
      "export default {\n  meta: {\n    fixable: 'code',\n  },\n}\n",
    )
    writeFileSync(
      path.join(partialDir, 'index.mts'),
      "export default {\n  meta: {\n    fixable: 'code',\n  },\n}\n",
    )
    writeFileSync(
      path.join(manualDir, 'index.mts'),
      "export default {\n  meta: {\n    // NOT fixable: 'code'\n    fixable: undefined,\n  },\n}\n",
    )

    assert.equal(oxlintRuleIsFixable(tmp, 'vowen/auto-rule'), true)
    assert.equal(oxlintRuleIsFixable(tmp, 'vowen/manual-rule'), false)
    assert.equal(oxlintRuleIsFixable(tmp, 'other/rule'), false)

    const violations = findAutofixOverlapViolations(
      tmp,
      new Set([
        'vowen/prefer-node-builtin-imports',
        'vowen/auto-rule',
        'vowen/partial-rule',
        'vowen/manual-rule',
      ]),
      {
        'vowen/partial-rule': 'Has non-deterministic residue.',
        'vowen/manual-rule': 'Stale: not fixable.',
        'vowen/absent-rule': 'Stale: not in AI_HANDLED_RULES.',
      },
    )
    assert.equal(violations.length, 4)
    assert.ok(
      violations.some(
        v =>
          v.ruleId === 'vowen/prefer-node-builtin-imports' &&
          /ast-grep/.test(v.reason),
      ),
    )
    assert.ok(
      violations.some(
        v => v.ruleId === 'vowen/auto-rule' && /fixable/.test(v.reason),
      ),
    )
    assert.ok(
      violations.some(
        v =>
          v.ruleId === 'vowen/manual-rule' &&
          /does not declare `fixable`/.test(v.reason),
      ),
    )
    assert.ok(
      violations.some(
        v =>
          v.ruleId === 'vowen/absent-rule' &&
          /absent from AI_HANDLED_RULES/.test(v.reason),
      ),
    )
  })

  it('passes against the live repository rule set and CLI entrypoint', () => {
    assert.deepEqual(findAutofixOverlapViolations(), [])
    const cli = spawnSync(process.execPath, [SCRIPT_PATH, '--quiet'], {
      encoding: 'utf8',
    })
    assert.equal(cli.status, 0, cli.stderr)
  })
})
