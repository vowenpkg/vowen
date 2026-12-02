import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  VOWEN_ROSTER_REL,
  decideWriteGate,
  gateWriteDest,
  isVowenPackProducer,
  isVowenPackProducerSlug,
  parseNonMemberOverride,
  probeMembership,
} from '../../../../.vowen/scripts/member/vowen-membership.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-membership-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function makeTempGitRepo(t: test.TestContext, originUrl?: string): string {
  const dir = makeTempDir(t)
  const initResult = spawnSync('git', ['init', '-q'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(initResult.status, 0, initResult.stderr)
  if (originUrl !== undefined) {
    const remoteResult = spawnSync(
      'git',
      ['remote', 'add', 'origin', originUrl],
      {
        cwd: dir,
        encoding: 'utf8',
      },
    )
    assert.equal(remoteResult.status, 0, remoteResult.stderr)
  }
  return dir
}

test('parseNonMemberOverride parses flag and --reason forms regardless of position', () => {
  assert.deepEqual(parseNonMemberOverride([]), {
    allowNonMember: false,
    reason: undefined,
  })

  assert.deepEqual(
    parseNonMemberOverride([
      '--dest',
      '/tmp/out',
      '--allow-non-member',
      '--reason',
      'sandbox smoke test',
    ]),
    {
      allowNonMember: true,
      reason: 'sandbox smoke test',
    },
  )

  assert.deepEqual(
    parseNonMemberOverride(['--reason=inline reason', '--allow-non-member']),
    {
      allowNonMember: true,
      reason: 'inline reason',
    },
  )

  assert.deepEqual(
    parseNonMemberOverride(['--allow-non-member', '--reason', '']),
    {
      allowNonMember: true,
      reason: undefined,
    },
  )

  assert.deepEqual(
    parseNonMemberOverride(['--allow-non-member', '--reason=']),
    {
      allowNonMember: true,
      reason: undefined,
    },
  )

  assert.deepEqual(parseNonMemberOverride(['--allow-non-member', '--reason']), {
    allowNonMember: true,
    reason: undefined,
  })
})

test('isVowenPackProducerSlug recognizes only the pack-producing roster repo case-insensitively', () => {
  assert.equal(isVowenPackProducerSlug(undefined), false)
  assert.equal(isVowenPackProducerSlug('vowen'), true)
  assert.equal(isVowenPackProducerSlug('VOWEN'), true)
  assert.equal(isVowenPackProducerSlug('vowen-cli'), false)
  assert.equal(isVowenPackProducerSlug('not-a-member'), false)
})

test('decideWriteGate allows members silently and enforces audited override for non-members', () => {
  const memberVerdict = decideWriteGate({
    destDir: '/tmp/vowen-cli',
    override: { allowNonMember: false, reason: undefined },
    probe: {
      member: true,
      originUrl: 'https://github.com/example-org/vowen-cli.git',
      slug: 'vowen-cli',
    },
    toolName: 'sync-driver',
  })
  assert.deepEqual(memberVerdict, { allowed: true, note: undefined })

  const missingReason = decideWriteGate({
    destDir: '/tmp/other',
    override: { allowNonMember: true, reason: undefined },
    probe: {
      member: false,
      originUrl: 'https://github.com/example-org/other.git',
      slug: 'other',
    },
    toolName: 'sync-driver',
  })
  assert.equal(missingReason.allowed, false)
  if (!missingReason.allowed) {
    assert.match(
      missingReason.message,
      /\[sync-driver\] Refused: --allow-non-member requires --reason "<why>"/u,
    )
  }

  const overriddenWithOrigin = decideWriteGate({
    destDir: '/tmp/other',
    override: { allowNonMember: true, reason: 'one-off migration' },
    probe: {
      member: false,
      originUrl: 'https://github.com/example-org/other.git',
      slug: 'other',
    },
    toolName: 'sync-driver',
  })
  assert.equal(overriddenWithOrigin.allowed, true)
  if (overriddenWithOrigin.allowed) {
    assert.match(
      overriddenWithOrigin.note ?? '',
      /\[sync-driver\] WARNING: writing into NON-member \/tmp\/other — origin: https:\/\/github\.com\/example-org\/other\.git — allowed by --allow-non-member\. Reason: one-off migration/u,
    )
  }

  const overriddenNoOrigin = decideWriteGate({
    destDir: '/tmp/local',
    override: { allowNonMember: true, reason: 'local test' },
    probe: {
      member: false,
      originUrl: undefined,
      slug: undefined,
    },
    toolName: 'sync-driver',
  })
  assert.equal(overriddenNoOrigin.allowed, true)
  if (overriddenNoOrigin.allowed) {
    assert.match(
      overriddenNoOrigin.note ?? '',
      /origin: none — no origin remote resolvable/u,
    )
  }

  const refusedWithOrigin = decideWriteGate({
    destDir: '/tmp/other',
    override: { allowNonMember: false, reason: undefined },
    probe: {
      member: false,
      originUrl: 'https://github.com/example-org/other.git',
      slug: 'other',
    },
    toolName: 'sync-driver',
  })
  assert.equal(refusedWithOrigin.allowed, false)
  if (!refusedWithOrigin.allowed) {
    assert.match(
      refusedWithOrigin.message,
      /\[sync-driver\] Refused: destination is not a vowen member\./u,
    )
    assert.match(refusedWithOrigin.message, new RegExp(VOWEN_ROSTER_REL, 'u'))
    assert.match(
      refusedWithOrigin.message,
      /origin: https:\/\/github\.com\/example-org\/other\.git/u,
    )
  }

  const refusedNoOrigin = decideWriteGate({
    destDir: '/tmp/local',
    override: { allowNonMember: false, reason: undefined },
    probe: {
      member: false,
      originUrl: undefined,
      slug: undefined,
    },
    toolName: 'sync-driver',
  })
  assert.equal(refusedNoOrigin.allowed, false)
  if (!refusedNoOrigin.allowed) {
    assert.match(
      refusedNoOrigin.message,
      /origin: none — no origin remote resolvable/u,
    )
  }
})

test('probeMembership, isVowenPackProducer, and gateWriteDest inspect origin remote in a git repo', t => {
  const nonGitDir = makeTempDir(t)
  assert.deepEqual(probeMembership(nonGitDir), {
    member: false,
    originUrl: undefined,
    slug: undefined,
  })
  assert.equal(isVowenPackProducer(nonGitDir), false)

  const noRemoteRepo = makeTempGitRepo(t)
  assert.deepEqual(probeMembership(noRemoteRepo), {
    member: false,
    originUrl: undefined,
    slug: undefined,
  })

  const unparseableRemoteRepo = makeTempGitRepo(t, 'local-only')
  assert.deepEqual(probeMembership(unparseableRemoteRepo), {
    member: false,
    originUrl: 'local-only',
    slug: undefined,
  })

  const nonMemberRepo = makeTempGitRepo(
    t,
    'https://github.com/example-org/unrelated-repo.git',
  )
  assert.deepEqual(probeMembership(nonMemberRepo), {
    member: false,
    originUrl: 'https://github.com/example-org/unrelated-repo.git',
    slug: 'unrelated-repo',
  })
  assert.equal(isVowenPackProducer(nonMemberRepo), false)

  const refused = gateWriteDest({
    destDir: nonMemberRepo,
    override: { allowNonMember: false, reason: undefined },
    toolName: 'bundle-fetch',
  })
  assert.equal(refused.allowed, false)

  const allowedOverride = gateWriteDest({
    destDir: nonMemberRepo,
    override: { allowNonMember: true, reason: 'verified fixture' },
    toolName: 'bundle-fetch',
  })
  assert.equal(allowedOverride.allowed, true)
  if (allowedOverride.allowed) {
    assert.match(allowedOverride.note ?? '', /verified fixture/u)
  }

  const memberRepo = makeTempGitRepo(
    t,
    'https://github.com/example-org/vowen-cli.git',
  )
  assert.deepEqual(probeMembership(memberRepo), {
    member: true,
    originUrl: 'https://github.com/example-org/vowen-cli.git',
    slug: 'vowen-cli',
  })
  assert.equal(isVowenPackProducer(memberRepo), false)
  assert.deepEqual(
    gateWriteDest({
      destDir: memberRepo,
      override: { allowNonMember: false, reason: undefined },
      toolName: 'bundle-fetch',
    }),
    { allowed: true, note: undefined },
  )

  const producerRepo = makeTempGitRepo(
    t,
    'git@github.com:example-org/vowen.git',
  )
  assert.deepEqual(probeMembership(producerRepo), {
    member: true,
    originUrl: 'git@github.com:example-org/vowen.git',
    slug: 'vowen',
  })
  assert.equal(isVowenPackProducer(producerRepo), true)
})
