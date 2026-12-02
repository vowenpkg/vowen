import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  botInstallSettingsUrl,
  MANAGED_MAIN_RULESET_NAME,
  MANAGED_TAG_RULESET_NAME,
  parseBrewSetupArgs,
  resolveDefaultTap,
  setupBrewPublish,
  tagProtectionRulesetPayload,
  tapMainRulesetPayload,
  type BrewSetupDeps,
} from '../../../packages/ship/scripts/setup-brew.mts'

describe('setup-brew helper', () => {
  it('parses CLI args and computes default tap and install URLs', () => {
    const args = parseBrewSetupArgs(['--repo', 'aiahpkg/aiah'])
    assert.deepEqual(args, {
      repo: 'aiahpkg/aiah',
      tap: 'aiahpkg/homebrew-tap',
      mode: 'pr',
      apply: false,
      json: false,
    })
    assert.equal(resolveDefaultTap('vowenpkg/vowen'), 'vowenpkg/homebrew-tap')
    assert.equal(
      botInstallSettingsUrl('aiahpkg', 'Organization'),
      'https://github.com/organizations/aiahpkg/settings/installations',
    )
    assert.equal(
      botInstallSettingsUrl('jdalton', 'User'),
      'https://github.com/settings/installations',
    )
  })

  it('builds canonical append-only main and immutable tag ruleset payloads', () => {
    const prMain = tapMainRulesetPayload('pr')
    assert.equal(prMain['name'], MANAGED_MAIN_RULESET_NAME)
    assert.equal(prMain['target'], 'branch')
    assert.equal(prMain['enforcement'], 'active')
    const prRuleTypes = (prMain['rules'] as Array<{ type: string }>).map(
      r => r.type,
    )
    assert.deepEqual(prRuleTypes, [
      'deletion',
      'non_fast_forward',
      'required_linear_history',
      'pull_request',
    ])

    const pushMain = tapMainRulesetPayload('push')
    const pushRuleTypes = (pushMain['rules'] as Array<{ type: string }>).map(
      r => r.type,
    )
    assert.deepEqual(pushRuleTypes, [
      'deletion',
      'non_fast_forward',
      'required_linear_history',
    ])

    const tagRuleset = tagProtectionRulesetPayload('refs/tags/*-v*')
    assert.equal(tagRuleset['name'], MANAGED_TAG_RULESET_NAME)
    assert.equal(tagRuleset['target'], 'tag')
    const tagRuleTypes = (tagRuleset['rules'] as Array<{ type: string }>).map(
      r => r.type,
    )
    assert.deepEqual(tagRuleTypes, ['deletion', 'non_fast_forward', 'update'])
    assert.equal(tagRuleTypes.includes('creation'), false)
  })

  it('dry-run reports missing tap, rulesets, and environment without mutating gh calls', () => {
    const calls: string[] = []
    const deps: BrewSetupDeps = {
      run: (cmd, args) => {
        calls.push(`${cmd} ${args.join(' ')}`)
        if (args[1] === '/repos/aiahpkg/homebrew-tap') {
          throw new Error('404')
        }
        if (args[1] === '/repos/aiahpkg/aiah/rulesets') {
          return '[]'
        }
        if (args[1] === '/repos/aiahpkg/aiah') {
          return JSON.stringify({
            default_branch: 'main',
            owner: { type: 'Organization' },
          })
        }
        if (args[1] === '/repos/aiahpkg/aiah/environments/publish-brew') {
          throw new Error('404')
        }
        if (args[1] === '/repos/aiahpkg/aiah/actions/variables') {
          return JSON.stringify({
            variables: [{ name: 'AIAH_PR_BOT_APP_ID' }],
          })
        }
        if (args[1] === '/repos/aiahpkg/aiah/actions/secrets') {
          return JSON.stringify({
            secrets: [{ name: 'AIAH_PR_BOT_PRIVATE_KEY' }],
          })
        }
        return ''
      },
      log: () => {},
    }

    const report = setupBrewPublish(
      parseBrewSetupArgs(['--repo', 'aiahpkg/aiah']),
      deps,
    )
    assert.equal(report.applied, false)
    assert.equal(report.tapExists, false)
    assert.equal(report.tapMainProtected, false)
    assert.equal(report.tapTagsProtected, false)
    assert.equal(report.sourceTagsProtected, false)
    assert.equal(report.environmentReady, false)
    assert.equal(report.prBotConfigured, true)
    assert.ok(
      report.actions.some(a =>
        a.includes('Confirm GitHub Immutable Releases is enabled'),
      ),
    )
    assert.equal(
      calls.some(
        c =>
          c.includes('repo create') ||
          c.includes('--method PUT') ||
          c.includes('--method POST'),
      ),
      false,
    )
  })

  it('apply creates tap, Formula/.gitkeep, immutability rulesets, and branch-restricted publish-brew environment', () => {
    const calls: Array<{ cmd: string; input?: string | undefined }> = []
    const deps: BrewSetupDeps = {
      run: (cmd, args, input) => {
        calls.push({ cmd: `${cmd} ${args.join(' ')}`, input })
        if (args[1] === '/repos/aiahpkg/homebrew-tap') {
          throw new Error('404')
        }
        if (
          args[1] === '/repos/aiahpkg/homebrew-tap/rulesets' ||
          args[1] === '/repos/aiahpkg/aiah/rulesets'
        ) {
          return '[]'
        }
        if (args[1] === '/repos/aiahpkg/aiah') {
          return JSON.stringify({
            default_branch: 'main',
            owner: { type: 'Organization' },
          })
        }
        if (args[1] === '/repos/aiahpkg/aiah/environments/publish-brew') {
          throw new Error('404')
        }
        if (args[1] === '/repos/aiahpkg/aiah/actions/variables') {
          return JSON.stringify({
            variables: [{ name: 'AIAH_PR_BOT_APP_ID' }],
          })
        }
        if (args[1] === '/repos/aiahpkg/aiah/actions/secrets') {
          return JSON.stringify({
            secrets: [{ name: 'AIAH_PR_BOT_PRIVATE_KEY' }],
          })
        }
        return ''
      },
      log: () => {},
    }

    const report = setupBrewPublish(
      parseBrewSetupArgs(['--repo', 'aiahpkg/aiah', '--apply']),
      deps,
    )
    assert.equal(report.applied, true)
    assert.equal(report.tapExists, true)
    assert.equal(report.tapMainProtected, true)
    assert.equal(report.tapTagsProtected, true)
    assert.equal(report.sourceTagsProtected, true)
    assert.equal(report.environmentReady, true)
    assert.ok(
      calls.some(c => c.cmd.includes('gh repo create aiahpkg/homebrew-tap')),
    )
    assert.ok(
      calls.some(c =>
        c.cmd.includes('/repos/aiahpkg/homebrew-tap/contents/Formula/.gitkeep'),
      ),
    )
    const tapMainPost = calls.find(
      c =>
        c.cmd.includes('--method POST /repos/aiahpkg/homebrew-tap/rulesets') &&
        c.input?.includes(MANAGED_MAIN_RULESET_NAME),
    )
    assert.ok(tapMainPost, 'expected tap main protection ruleset POST')
    assert.ok(tapMainPost.input?.includes('"pull_request"'))

    const tapTagPost = calls.find(
      c =>
        c.cmd.includes('--method POST /repos/aiahpkg/homebrew-tap/rulesets') &&
        c.input?.includes(MANAGED_TAG_RULESET_NAME),
    )
    assert.ok(tapTagPost, 'expected tap tag protection ruleset POST')
    assert.ok(tapTagPost.input?.includes('refs/tags/*-v*'))

    const sourceTagPost = calls.find(
      c =>
        c.cmd.includes('--method POST /repos/aiahpkg/aiah/rulesets') &&
        c.input?.includes(MANAGED_TAG_RULESET_NAME),
    )
    assert.ok(sourceTagPost, 'expected source tag protection ruleset POST')
    assert.ok(sourceTagPost.input?.includes('refs/tags/v*'))

    assert.ok(
      calls.some(c =>
        c.cmd.includes('/repos/aiahpkg/aiah/environments/publish-brew'),
      ),
    )
    assert.ok(calls.some(c => c.cmd.includes('name=v*')))
  })

  it('is idempotent when tap, rulesets, environment, and bots are already configured', () => {
    const calls: string[] = []
    const deps: BrewSetupDeps = {
      run: (cmd, args) => {
        calls.push(`${cmd} ${args.join(' ')}`)
        if (args[1] === '/repos/aiahpkg/homebrew-tap/rulesets') {
          return JSON.stringify([
            { id: 10, name: MANAGED_MAIN_RULESET_NAME, target: 'branch' },
            { id: 11, name: MANAGED_TAG_RULESET_NAME, target: 'tag' },
          ])
        }
        if (args[1] === '/repos/aiahpkg/homebrew-tap/rulesets/10') {
          return JSON.stringify(tapMainRulesetPayload('pr'))
        }
        if (args[1] === '/repos/aiahpkg/homebrew-tap/rulesets/11') {
          return JSON.stringify(tagProtectionRulesetPayload('refs/tags/*-v*'))
        }
        if (args[1] === '/repos/aiahpkg/aiah/rulesets') {
          return JSON.stringify([
            { id: 20, name: MANAGED_TAG_RULESET_NAME, target: 'tag' },
          ])
        }
        if (args[1] === '/repos/aiahpkg/aiah/rulesets/20') {
          return JSON.stringify(tagProtectionRulesetPayload('refs/tags/v*'))
        }
        if (args[1] === '/repos/aiahpkg/aiah') {
          return JSON.stringify({
            default_branch: 'main',
            owner: { type: 'Organization' },
          })
        }
        if (args[1] === '/repos/aiahpkg/aiah/actions/variables') {
          return JSON.stringify({
            variables: [{ name: 'VOWEN_PR_CLIENT_ID' }],
          })
        }
        if (args[1] === '/repos/aiahpkg/aiah/actions/secrets') {
          return JSON.stringify({
            secrets: [{ name: 'VOWEN_PR_APP_PRIVATE_KEY' }],
          })
        }
        return '{}'
      },
      log: () => {},
    }

    const report = setupBrewPublish(
      parseBrewSetupArgs(['--repo', 'aiahpkg/aiah', '--apply']),
      deps,
    )
    assert.equal(report.tapExists, true)
    assert.equal(report.tapMainProtected, true)
    assert.equal(report.tapTagsProtected, true)
    assert.equal(report.sourceTagsProtected, true)
    assert.equal(report.environmentReady, true)
    assert.equal(report.prBotConfigured, true)
    assert.equal(
      calls.some(
        c =>
          c.includes('repo create') ||
          c.includes('--method PUT') ||
          c.includes('--method POST'),
      ),
      false,
    )
  })

  it('rejects rulesets with ref exclusions and updates an incomplete same-target managed ruleset via PUT', () => {
    const calls: Array<{ cmd: string; input?: string | undefined }> = []
    const deps: BrewSetupDeps = {
      run: (cmd, args, input) => {
        calls.push({ cmd: `${cmd} ${args.join(' ')}`, input })
        if (args[1] === '/repos/aiahpkg/homebrew-tap/rulesets') {
          return JSON.stringify([
            // Wrong target with managed main name should NOT be overwritten for branch target
            { id: 99, name: MANAGED_MAIN_RULESET_NAME, target: 'tag' },
            // Real managed branch ruleset, but missing required_linear_history
            { id: 10, name: MANAGED_MAIN_RULESET_NAME, target: 'branch' },
            // Tag ruleset with exclude list should NOT satisfy immutable tag coverage
            { id: 11, name: MANAGED_TAG_RULESET_NAME, target: 'tag' },
          ])
        }
        if (args[1] === '/repos/aiahpkg/homebrew-tap/rulesets/10') {
          return JSON.stringify({
            ...tapMainRulesetPayload('pr'),
            rules: [{ type: 'deletion' }],
          })
        }
        if (args[1] === '/repos/aiahpkg/homebrew-tap/rulesets/11') {
          return JSON.stringify({
            ...tagProtectionRulesetPayload('~ALL'),
            conditions: {
              ref_name: {
                include: ['~ALL'],
                exclude: ['refs/tags/*-v*'],
              },
            },
          })
        }
        if (args[1] === '/repos/aiahpkg/aiah/rulesets') {
          return JSON.stringify([
            { id: 20, name: MANAGED_TAG_RULESET_NAME, target: 'tag' },
          ])
        }
        if (args[1] === '/repos/aiahpkg/aiah/rulesets/20') {
          return JSON.stringify(tagProtectionRulesetPayload('refs/tags/v*'))
        }
        if (args[1] === '/repos/aiahpkg/aiah') {
          return JSON.stringify({
            default_branch: 'main',
            owner: { type: 'Organization' },
          })
        }
        if (args[1] === '/repos/aiahpkg/aiah/actions/variables') {
          return JSON.stringify({
            variables: [{ name: 'VOWEN_PR_CLIENT_ID' }],
          })
        }
        if (args[1] === '/repos/aiahpkg/aiah/actions/secrets') {
          return JSON.stringify({
            secrets: [{ name: 'VOWEN_PR_APP_PRIVATE_KEY' }],
          })
        }
        return '{}'
      },
      log: () => {},
    }

    const report = setupBrewPublish(
      parseBrewSetupArgs(['--repo', 'aiahpkg/aiah', '--apply']),
      deps,
    )
    assert.equal(report.tapMainProtected, true)
    assert.equal(report.tapTagsProtected, true)
    assert.ok(
      calls.some(c =>
        c.cmd.includes('--method PUT /repos/aiahpkg/homebrew-tap/rulesets/10'),
      ),
      'expected PUT against branch ruleset 10, not tag ruleset 99',
    )
    assert.equal(
      calls.some(c =>
        c.cmd.includes('--method PUT /repos/aiahpkg/homebrew-tap/rulesets/99'),
      ),
      false,
    )
    assert.ok(
      calls.some(c =>
        c.cmd.includes('--method PUT /repos/aiahpkg/homebrew-tap/rulesets/11'),
      ),
      'expected PUT against excluded tag ruleset 11',
    )
  })
})
