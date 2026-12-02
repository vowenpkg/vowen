import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_SURFACE_MAX_WORDS,
  OUTBOUND_SURFACE_PROMPT,
  OUTBOUND_SURFACES,
  surfaceById,
  surfaceForTool,
  type OutboundSurfaceId,
} from '../../../../.vowen/scripts/prose/outbound-surfaces.mts'

test('OUTBOUND_SURFACES is frozen and exposes expected registry entries', () => {
  assert.equal(DEFAULT_SURFACE_MAX_WORDS, 400)
  assert.equal(Object.isFrozen(OUTBOUND_SURFACES), true)
  assert.equal(OUTBOUND_SURFACES.length, 8)
  for (const surface of OUTBOUND_SURFACES) {
    assert.equal(Object.isFrozen(surface), true)
    assert.equal(surfaceById(surface.id), surface)
  }
  assert.equal(surfaceById('non-existent' as OutboundSurfaceId), undefined)
})

test('surfaceForTool maps direct Linear/Notion names, Slack patterns, and unknown tools', () => {
  assert.equal(surfaceForTool('mcp__claude_ai_Linear__save_comment'), 'linear')
  assert.equal(
    surfaceForTool('mcp__claude_ai_Notion__notion-create-comment'),
    'notion-comment',
  )
  assert.equal(surfaceForTool('mcp__vowen_linear__save_diff_comment'), 'linear')
  assert.equal(
    surfaceForTool('mcp__vowen_notion__notion_create_comment'),
    'notion-comment',
  )

  assert.equal(surfaceForTool('mcp__Slack__send_message'), 'slack')
  assert.equal(
    surfaceForTool('mcp__workspace_slack__post_send_message'),
    'slack',
  )

  assert.equal(surfaceForTool('mcp__slack__list_channels'), undefined)
  assert.equal(surfaceForTool('mcp__github__send_message'), undefined)
  assert.equal(surfaceForTool('bash'), undefined)
})

test('OUTBOUND_SURFACE_PROMPT renders header and one bullet per surface', () => {
  const lines = OUTBOUND_SURFACE_PROMPT.split('\n')
  assert.equal(lines[0], 'Outbound-surface shapes (verbatim, non-negotiable):')
  assert.equal(lines.length, OUTBOUND_SURFACES.length + 1)
  for (const surface of OUTBOUND_SURFACES) {
    assert.ok(
      lines.some(line => line.startsWith(`- ${surface.label}: `)),
      `missing prompt line for ${surface.id}`,
    )
  }
})
