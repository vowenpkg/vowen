import assert from 'node:assert/strict'
import test from 'node:test'

import {
  FOOTER_CLOSE,
  FOOTER_HEADLINE,
  FOOTER_OPEN,
} from '../../../../../../.vowen/scripts/researching-recency/lib/markers.mts'
import { renderFooter } from '../../../../../../.vowen/scripts/researching-recency/lib/render/footer.mts'
import type {
  SourceItem,
  SourceResult,
} from '../../../../../../.vowen/scripts/researching-recency/lib/types.mts'

function dummyItem(id: string): SourceItem {
  return {
    itemId: id,
    source: 'hackernews',
    title: id,
    body: '',
    url: `https://example.com/${id}`,
    engagement: {},
    snippet: '',
    metadata: {},
  }
}

test('renderFooter renders ok, skipped, and error statuses with singular/plural counts and notes', () => {
  const results: SourceResult[] = [
    { source: 'hackernews', status: 'ok', items: [dummyItem('1')] },
    {
      source: 'github',
      status: 'ok',
      items: [dummyItem('2'), dummyItem('3')],
    },
    {
      source: 'x',
      status: 'skipped',
      items: [],
      note: 'no XAI_API_KEY',
    },
    {
      source: 'reddit',
      status: 'error',
      items: [],
      note: 'HTTP 503',
    },
  ]

  const rendered = renderFooter(results, '/tmp/out/report.md')
  assert.equal(
    rendered,
    [
      FOOTER_OPEN,
      FOOTER_HEADLINE,
      '',
      '✅ hackernews: 1 item',
      '✅ github: 2 items',
      '⏭️ x: 0 items (no XAI_API_KEY)',
      '❌ reddit: 0 items (HTTP 503)',
      '',
      'Saved: /tmp/out/report.md',
      FOOTER_CLOSE,
    ].join('\n'),
  )
})
