import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  checkAssetModelAndEffort,
  expectedEffortForModel,
  scanCatalogModelAndEffort,
} from '../../../../.vowen/scripts/check/catalog-assets-have-model-and-effort.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/catalog-assets-have-model-and-effort.mts',
    import.meta.url,
  ),
)

describe('catalog-assets-have-model-and-effort', () => {
  it('maps model families to canonical effort levels', () => {
    assert.equal(expectedEffortForModel('claude-haiku-4-5'), 'low')
    assert.equal(expectedEffortForModel('haiku'), 'low')
    assert.equal(expectedEffortForModel('nano'), 'low')
    assert.equal(expectedEffortForModel('claude-sonnet-5'), 'medium')
    assert.equal(expectedEffortForModel('claude-opus-5'), 'high')
    assert.equal(expectedEffortForModel('gpt-6-luna'), 'low')
    assert.equal(
      expectedEffortForModel('accounts/fireworks/models/deepseek-v4-flash'),
      'low',
    )
    assert.equal(expectedEffortForModel('hf:zai-org/GLM-4.7-Flash'), 'low')
    assert.equal(expectedEffortForModel('gpt-6-sol'), undefined)
  })

  it('flags missing frontmatter, missing model/effort, off-canonical model, and mismatched effort', () => {
    assert.equal(checkAssetModelAndEffort('a.md', '# No fm').length, 1)
    assert.deepEqual(
      checkAssetModelAndEffort(
        'ok.md',
        '---\nname: ok\nmodel: claude-haiku-4-5\neffort: low\n---\nbody\n',
      ),
      [],
    )
    const missingBoth = checkAssetModelAndEffort(
      'missing.md',
      '---\nname: missing\n---\nbody\n',
    )
    assert.equal(missingBoth.length, 2)
    assert.match(missingBoth[0]!.reason, /missing `model:`/)
    assert.match(missingBoth[1]!.reason, /missing `effort:`/)

    const badModel = checkAssetModelAndEffort(
      'bad.md',
      '---\nname: bad\nmodel: claude-unknown-99\neffort: low\n---\nbody\n',
    )
    assert.equal(badModel.length, 1)
    assert.match(badModel[0]!.reason, /not a canonical model/)

    const mismatch = checkAssetModelAndEffort(
      'mismatch.md',
      '---\nname: mismatch\nmodel: claude-haiku-4-5\neffort: high\n---\nbody\n',
    )
    assert.equal(mismatch.length, 1)
    assert.match(mismatch[0]!.reason, /expected 'low'/)

    const badEffort = checkAssetModelAndEffort(
      'bad-effort.md',
      '---\nname: bad\nmodel: claude-haiku-4-5\neffort: turbo\n---\nbody\n',
    )
    assert.equal(badEffort.length, 1)
    assert.match(badEffort[0]!.reason, /effort 'turbo' is invalid/)
  })

  it('scans temp fixtures and passes against the live repository catalog', t => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-catalog-me-'))
    t.after(() => rmSync(tmp, { force: true, recursive: true }))

    const skillDir = path.join(tmp, 'packages/ai/catalog/skills/vowen/demo')
    const agentDir = path.join(tmp, 'packages/ai/catalog/agents/vowen')
    mkdirSync(skillDir, { recursive: true })
    mkdirSync(agentDir, { recursive: true })
    writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      '---\nname: demo\nmodel: claude-haiku-4-5\neffort: low\n---\nbody\n',
    )
    writeFileSync(
      path.join(agentDir, 'bot.md'),
      '---\nname: bot\nmodel: claude-sonnet-5\n---\nbody\n',
    )
    const res = scanCatalogModelAndEffort(tmp)
    assert.equal(res.checked, 2)
    assert.equal(res.violations.length, 1)
    assert.match(res.violations[0]!.file, /bot\.md$/)

    // Live repo must have zero violations across all 98 skills + 8 agents.
    const live = scanCatalogModelAndEffort()
    assert.ok(live.checked >= 106, `expected >=106 assets, saw ${live.checked}`)
    assert.deepEqual(live.violations, [])

    const cli = spawnSync(process.execPath, [SCRIPT_PATH, '--quiet'], {
      encoding: 'utf8',
    })
    assert.equal(cli.status, 0, cli.stderr)
  })
})
