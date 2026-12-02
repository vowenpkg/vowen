import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  AI_PROFILE,
  BASH_ALLOW,
} from '../../../../.vowen/scripts/ai/profiles.mts'

describe('profiles', () => {
  it('defines composable BASH_ALLOW building blocks', () => {
    assert.deepEqual(BASH_ALLOW, {
      gitRead: ['Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)'],
      gitWrite: ['Bash(git add:*)', 'Bash(git commit:*)'],
      node: ['Bash(node:*)'],
      pkgExec: ['Bash(pnpm exec:*)'],
      test: ['Bash(pnpm run:*)', 'Bash(pnpm test:*)'],
    })
  })

  it('defines each AI_PROFILE tier with expected permissions and tools', () => {
    assert.deepEqual(AI_PROFILE.read, {
      allow: [],
      disallow: ['Agent', 'Bash', 'Edit', 'Write'],
      permissionMode: 'dontAsk',
      tools: ['Glob', 'Grep', 'Read', 'WebFetch', 'WebSearch'],
    })

    assert.deepEqual(AI_PROFILE.edit, {
      allow: [],
      disallow: ['Agent', 'Bash', 'WebFetch', 'WebSearch', 'Write'],
      permissionMode: 'acceptEdits',
      tools: ['Edit', 'Glob', 'Grep', 'Read'],
    })

    assert.deepEqual(AI_PROFILE.create, {
      allow: [],
      disallow: ['Agent', 'Bash', 'WebFetch', 'WebSearch'],
      permissionMode: 'acceptEdits',
      tools: ['Edit', 'Glob', 'Grep', 'Read', 'Write'],
    })

    assert.deepEqual(AI_PROFILE.verify, {
      allow: [
        'Bash(git status:*)',
        'Bash(git diff:*)',
        'Bash(git log:*)',
        'Bash(node:*)',
        'Bash(pnpm run:*)',
        'Bash(pnpm test:*)',
      ],
      disallow: ['Agent', 'WebFetch', 'WebSearch'],
      permissionMode: 'acceptEdits',
      tools: ['Bash', 'Edit', 'Glob', 'Grep', 'Read', 'Write'],
    })

    assert.deepEqual(AI_PROFILE.full, {
      allow: [
        'Bash(git status:*)',
        'Bash(git diff:*)',
        'Bash(git log:*)',
        'Bash(node:*)',
        'Bash(pnpm run:*)',
        'Bash(pnpm test:*)',
        'Bash(git add:*)',
        'Bash(git commit:*)',
        'Bash(pnpm exec:*)',
      ],
      disallow: ['Agent', 'WebFetch', 'WebSearch'],
      permissionMode: 'acceptEdits',
      tools: ['Bash', 'Edit', 'Glob', 'Grep', 'Read', 'Write'],
    })
  })

  it('maintains a capability ladder from edit through full and always disallows Agent', () => {
    const orderedTiers = ['read', 'edit', 'create', 'verify', 'full'] as const
    for (const tier of orderedTiers) {
      assert.ok(AI_PROFILE[tier].disallow.includes('Agent'))
    }

    const editTools = new Set(AI_PROFILE.edit.tools)
    const createTools = new Set(AI_PROFILE.create.tools)
    const verifyTools = new Set(AI_PROFILE.verify.tools)
    const fullTools = new Set(AI_PROFILE.full.tools)

    for (const tool of editTools) {
      assert.ok(createTools.has(tool))
    }
    for (const tool of createTools) {
      assert.ok(verifyTools.has(tool))
    }
    for (const tool of verifyTools) {
      assert.ok(fullTools.has(tool))
    }
    for (const entry of AI_PROFILE.verify.allow) {
      assert.ok(AI_PROFILE.full.allow.includes(entry))
    }
  })
})
