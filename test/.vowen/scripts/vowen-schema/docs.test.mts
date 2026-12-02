import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Value } from '@sinclair/typebox/value'

import { DocsSchema } from '../../../../.vowen/scripts/vowen-schema/docs.mts'

describe('DocsSchema', () => {
  it('accepts empty object and valid docs configuration', () => {
    assert.equal(Value.Check(DocsSchema, {}), true)
    assert.equal(
      Value.Check(DocsSchema, {
        apiMd: true,
        llmsTxt: false,
        surfaces: [
          {
            kind: 'api',
            hub: 'docs/api.md',
            sources: ['src/index.ts'],
            generate: 'gen:docs',
            check: 'check:docs',
          },
          { kind: 'commands', hub: 'https://example.com/commands' },
          { kind: 'service', hub: 'https://example.com/service' },
          { kind: 'guide', hub: 'docs/guide.md' },
          { kind: 'action', hub: 'docs/action.md' },
          { kind: 'workflows', hub: 'docs/workflows.md' },
        ],
      }),
      true,
    )
  })

  it('rejects invalid surface kind, hub pattern, or extra fields', () => {
    assert.equal(
      Value.Check(DocsSchema, {
        surfaces: [{ kind: 'blog', hub: 'docs/blog.md' }],
      }),
      false,
    )
    assert.equal(
      Value.Check(DocsSchema, {
        surfaces: [{ kind: 'guide', hub: 'http://insecure.example.com' }],
      }),
      false,
    )
    assert.equal(
      Value.Check(DocsSchema, {
        surfaces: [{ kind: 'guide', hub: 'docs/guide.md', extra: true }],
      }),
      false,
    )
    assert.equal(Value.Check(DocsSchema, { extra: true }), false)
  })
})
