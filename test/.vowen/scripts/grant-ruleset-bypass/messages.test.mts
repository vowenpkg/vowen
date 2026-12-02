import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  DEFAULT_RULESET_SELECTOR,
  MANAGED_RULESET_IDENTITIES,
  resolveManagedRulesetIdentity,
} from '../../../../.vowen/scripts/github/managed-ruleset-identity.mts'
import {
  absentRulesetRefusal,
  expiryNotice,
  formatBypassActors,
  ghFailureRefusal,
  grantNeedsYesRefusal,
  nonMemberRefusal,
  rosterMissingRefusal,
  ruleDropRefusal,
  statusReport,
  targetMismatchRefusal,
  usageText,
} from '../../../../.vowen/scripts/grant-ruleset-bypass/messages.mts'
import {
  REPOSITORY_ADMIN_BYPASS,
  TOOL_NAME,
} from '../../../../.vowen/scripts/grant-ruleset-bypass/ruleset-model.mts'
import type { RulesetSnapshot } from '../../../../.vowen/scripts/grant-ruleset-bypass/ruleset-model.mts'

const BRANCH_IDENTITY = resolveManagedRulesetIdentity('branch')
const TAG_IDENTITY = resolveManagedRulesetIdentity('tag')
const TARGET = { owner: 'acme', name: 'vowen-cli' }

const SAMPLE_SNAPSHOT: RulesetSnapshot = {
  id: 321,
  name: BRANCH_IDENTITY.name,
  target: 'branch',
  enforcement: 'active',
  conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
  rules: [{ type: 'non_fast_forward' }, { type: 'deletion' }],
  bypassActors: [
    REPOSITORY_ADMIN_BYPASS,
    { actor_id: 42, actor_type: 'User', bypass_mode: 'always' },
  ],
}

describe('formatBypassActors', () => {
  it('renders explicit none message when actor list is empty', () => {
    assert.equal(
      formatBypassActors([], 'the default branch'),
      '  (none — nobody can rewrite or delete the default branch)',
    )
  })

  it('renders one line per bypass actor with type, id, and bypass_mode', () => {
    assert.equal(
      formatBypassActors(SAMPLE_SNAPSHOT.bypassActors, 'the default branch'),
      [
        '  - RepositoryRole 5 (bypass_mode: always)',
        '  - User 42 (bypass_mode: always)',
      ].join('\n'),
    )
  })
})

describe('statusReport', () => {
  it('includes target, identity name, enforcement, sorted rule types, and bypass actors', () => {
    const out = statusReport({
      identity: BRANCH_IDENTITY,
      snapshot: SAMPLE_SNAPSHOT,
      target: TARGET,
    })
    assert.match(
      out,
      /^grant-ruleset-bypass: acme\/vowen-cli — vowen-main-protection \(branch, active, rules: deletion, non_fast_forward\)/,
    )
    assert.match(out, /bypass actors:/)
    assert.match(out, /- User 42 \(bypass_mode: always\)/)
  })

  it('renders empty bypass actors cleanly in status output', () => {
    const emptySnapshot: RulesetSnapshot = {
      ...SAMPLE_SNAPSHOT,
      id: 654,
      name: TAG_IDENTITY.name,
      target: 'tag',
      bypassActors: [],
    }
    const out = statusReport({
      identity: TAG_IDENTITY,
      snapshot: emptySnapshot,
      target: TARGET,
    })
    assert.match(
      out,
      /\(none — nobody can rewrite or delete the v\* release tags\)/,
    )
  })
})

describe('refusal and notice builders', () => {
  it('formats rosterMissingRefusal with path and structured sections', () => {
    const out = rosterMissingRefusal('/tmp/missing/vowen-repos.json')
    assert.match(out, new RegExp(`\\[${TOOL_NAME}\\] Refused:`))
    assert.match(out, /Where:\s+\/tmp\/missing\/vowen-repos\.json/)
    assert.match(out, /Saw:/)
    assert.match(out, /Wanted:/)
    assert.match(out, /Fix:/)
  })

  it('formats nonMemberRefusal naming the selected ruleset', () => {
    const out = nonMemberRefusal({
      identity: TAG_IDENTITY,
      repoName: 'stranger-repo',
    })
    assert.match(out, /'stranger-repo' is not a vowen-roster member/)
    assert.match(out, /vowen-tag-protection ruleset/)
  })

  it('formats grantNeedsYesRefusal naming repo, ruleset, and protected refs', () => {
    const out = grantNeedsYesRefusal({
      identity: BRANCH_IDENTITY,
      target: TARGET,
    })
    assert.match(out, /--grant needs --yes/)
    assert.match(out, /acme\/vowen-cli — vowen-main-protection/)
    assert.match(out, /the default branch/)
  })

  it('formats absentRulesetRefusal naming the owning check script and refs', () => {
    const out = absentRulesetRefusal({
      identity: TAG_IDENTITY,
      target: TARGET,
    })
    assert.match(out, /no vowen-tag-protection ruleset to grant against/)
    assert.match(out, /release-tags-are-immutable\.mts --fix/)
    assert.match(out, /refs\/tags\/v\*/)
  })

  it('formats targetMismatchRefusal naming actual and expected targets', () => {
    const mismatched: RulesetSnapshot = {
      ...SAMPLE_SNAPSHOT,
      id: 999,
      target: 'branch',
    }
    const out = targetMismatchRefusal({
      identity: TAG_IDENTITY,
      snapshot: mismatched,
      target: TARGET,
    })
    assert.match(out, /vowen-tag-protection does not target tag/)
    assert.match(out, /ruleset 999/)
    assert.match(out, /target 'branch'/)
    assert.match(out, /target 'tag'/)
    assert.match(out, /release-tags-are-immutable\.mts --fix/)
  })

  it('formats ghFailureRefusal with stderr detail and empty-stderr fallback', () => {
    const withDetail = ghFailureRefusal({
      detail: 'HTTP 403 Forbidden',
      identity: BRANCH_IDENTITY,
      target: TARGET,
      what: 'cannot update ruleset 321',
    })
    assert.match(withDetail, /Failed: cannot update ruleset 321\./)
    assert.match(withDetail, /Saw:\s+HTTP 403 Forbidden/)
    assert.match(withDetail, /gh api repos\/acme\/vowen-cli --jq \.permissions/)

    const withoutDetail = ghFailureRefusal({
      detail: '',
      identity: TAG_IDENTITY,
      target: TARGET,
      what: 'cannot read ruleset',
    })
    assert.match(withoutDetail, /gh exited non-zero with no stderr\./)
  })

  it('formats ruleDropRefusal listing dropped rules and owner script', () => {
    const out = ruleDropRefusal({
      dropped: ['deletion', 'non_fast_forward'],
      identity: BRANCH_IDENTITY,
      target: TARGET,
    })
    assert.match(out, /write DROPPED protection rules/)
    assert.match(out, /deletion, non_fast_forward/)
    assert.match(out, /main-branch-rules-are-enforced\.mts --fix/)
  })

  it('formats expiryNotice naming owner script, ruleset, and actor login', () => {
    const out = expiryNotice({
      identity: TAG_IDENTITY,
      login: 'octocat',
    })
    assert.match(out, /TEMPORARY and self-expiring/)
    assert.match(out, /release-tags-are-immutable\.mts --fix/)
    assert.match(out, /vowen-tag-protection/)
    assert.match(out, /each time octocat uses it/)
    assert.match(out, /--revoke/)
  })
})

describe('usageText', () => {
  it('lists every managed ruleset selector flag and the default flag', () => {
    const out = usageText()
    const defaultFlag = resolveManagedRulesetIdentity(
      DEFAULT_RULESET_SELECTOR,
    ).flag
    assert.match(out, /Usage: node \.vowen\/scripts\/grant-ruleset-bypass\.mts/)
    for (const identity of MANAGED_RULESET_IDENTITIES) {
      assert.ok(out.includes(identity.flag), `missing flag ${identity.flag}`)
      assert.ok(out.includes(identity.name), `missing name ${identity.name}`)
    }
    assert.ok(out.includes(`defaults to ${defaultFlag}`))
  })
})
