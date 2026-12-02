import assert from 'node:assert/strict'
import test from 'node:test'

import {
  parsePatchResult,
  parseReviewResult,
  renderPatchesMd,
  summarizeOutcomes,
  unescapeEntities,
} from '../../../../../.vowen/scripts/patching-findings/lib/patch-parse.mts'
import type { PatchOutcome } from '../../../../../.vowen/scripts/patching-findings/lib/patch-parse.mts'

test('unescapeEntities decodes HTML entities and leaves plain text unchanged', () => {
  assert.equal(unescapeEntities('plain text'), 'plain text')
  assert.equal(
    unescapeEntities('a &lt; b &amp;&amp; c &gt; d'),
    'a < b && c > d',
  )
})

test('parsePatchResult extracts all five tags, unescapes entities, and detects no_patch', () => {
  const patchedReply = `Here is the fix:
\`\`\`xml
<patch_diff>
--- a/file.ts
+++ b/file.ts
@@ -1 +1 @@
-if (a &lt; b &amp;&amp; c &gt; d)
+if (a &lt;= b &amp;&amp; c &gt;= d)
</patch_diff>
<rationale>  Fix off-by-one &amp; boundary check.  </rationale>
<variants_checked>Checked sibling.ts</variants_checked>
<bypass_considered>None found</bypass_considered>
<test_note>Added unit test</test_note>
\`\`\``

  assert.deepEqual(parsePatchResult(patchedReply), {
    bypass_considered: 'None found',
    patch_diff:
      '--- a/file.ts\n+++ b/file.ts\n@@ -1 +1 @@\n-if (a < b && c > d)\n+if (a <= b && c >= d)',
    rationale: 'Fix off-by-one & boundary check.',
    status: 'patched',
    test_note: 'Added unit test',
    variants_checked: 'Checked sibling.ts',
  })

  const noneReply = `<patch_diff>  none  </patch_diff><rationale>Not a bug</rationale>`
  assert.deepEqual(parsePatchResult(noneReply), {
    bypass_considered: '',
    patch_diff: 'none',
    rationale: 'Not a bug',
    status: 'no_patch',
    test_note: '',
    variants_checked: '',
  })

  assert.deepEqual(parsePatchResult('no tags present'), {
    bypass_considered: '',
    patch_diff: '',
    rationale: '',
    status: 'no_patch',
    test_note: '',
    variants_checked: '',
  })
})

test('parseReviewResult parses review block fields and flags style contradictions without altering verdict', () => {
  const contradictingAccept = `Looks good functionally.
review: accept
STYLE_SCORE: 4
OUT_OF_SCOPE_HUNKS: src/a.ts:10, , src/b.ts:22
REASON: Fixes the bug
across two lines.

Trailing paragraph ignored.`

  assert.deepEqual(parseReviewResult(contradictingAccept), {
    out_of_scope_hunks: ['src/a.ts:10', 'src/b.ts:22'],
    review: 'ACCEPT',
    review_reason: 'Fixes the bug\nacross two lines.',
    style_contradiction: true,
    style_score: 4,
  })

  const cleanAccept = `REVIEW: ACCEPT
STYLE_SCORE: 5
OUT_OF_SCOPE_HUNKS: None
REASON: Clean and minimal.`

  assert.deepEqual(parseReviewResult(cleanAccept), {
    out_of_scope_hunks: [],
    review: 'ACCEPT',
    review_reason: 'Clean and minimal.',
    style_contradiction: false,
    style_score: 5,
  })

  const rejectLowStyle = `REVIEW: REJECT
STYLE_SCORE: 2
OUT_OF_SCOPE_HUNKS: , , 
REASON: Wrong approach`

  assert.deepEqual(parseReviewResult(rejectLowStyle), {
    out_of_scope_hunks: [],
    review: 'REJECT',
    review_reason: 'Wrong approach',
    style_contradiction: false,
    style_score: 2,
  })

  const acceptWithoutStyle = `REVIEW: ACCEPT
REASON: Missing score`

  assert.deepEqual(parseReviewResult(acceptWithoutStyle), {
    out_of_scope_hunks: [],
    review: 'ACCEPT',
    review_reason: 'Missing score',
    style_contradiction: false,
    style_score: undefined,
  })

  assert.deepEqual(parseReviewResult('unstructured response'), {
    out_of_scope_hunks: [],
    review: undefined,
    review_reason: '',
    style_contradiction: false,
    style_score: undefined,
  })
})

test('summarizeOutcomes counts applied, rejected, and skipped outcomes', () => {
  assert.deepEqual(summarizeOutcomes([]), {
    applied: 0,
    rejected: 0,
    skipped: 0,
    total: 0,
  })

  const outcomes: PatchOutcome[] = [
    { applied: true, id: 'F-1', review: 'ACCEPT', status: 'patched' },
    { applied: false, id: 'F-2', review: 'REJECT', status: 'patched' },
    { applied: false, id: 'F-3', status: 'no_patch' },
    { applied: false, id: 'F-4', review: 'ACCEPT', status: 'patched' },
  ]

  assert.deepEqual(summarizeOutcomes(outcomes), {
    applied: 1,
    rejected: 1,
    skipped: 2,
    total: 4,
  })
})

test('renderPatchesMd renders Landed, Rejected, and Skipped sections with and without optional metadata', () => {
  const outcomes: PatchOutcome[] = [
    {
      applied: true,
      commit_sha: 'abc1234',
      file: 'src/auth.ts',
      id: 'F-1',
      line: 42,
      rationale: 'Validate token expiry',
      review: 'ACCEPT',
      severity: 'HIGH',
      status: 'patched',
      title: 'Missing expiry check',
      variants_checked: 'Checked refresh handler',
    },
    {
      applied: true,
      file: 'src/only-file.ts',
      id: 'F-2',
      status: 'patched',
    },
    {
      applied: true,
      id: 'F-3',
      status: 'patched',
    },
    {
      applied: false,
      id: 'F-4',
      review: 'REJECT',
      review_reason: 'Breaks backward compat',
      status: 'patched',
      title: 'Strict header check',
    },
    {
      applied: false,
      id: 'F-5',
      review: 'REJECT',
      status: 'patched',
    },
    {
      applied: false,
      id: 'F-6',
      skip_reason: 'Patch did not apply',
      status: 'patched',
      title: 'Stale hunk',
    },
    {
      applied: false,
      id: 'F-7',
      status: 'no_patch',
    },
  ]

  const md = renderPatchesMd({
    findingsPath: 'findings.json',
    outcomes,
    repo: '/repo/app',
  })

  assert.equal(
    md,
    [
      '# Security Patches',
      '',
      '**Input:** findings.json · **Repo:** /repo/app · 7 findings → 3 applied, 2 rejected, 2 skipped',
      '',
      '## Landed',
      '### [HIGH] Missing expiry check (F-1) · `src/auth.ts:42` · commit abc1234',
      '**Rationale:** Validate token expiry',
      '**Variants checked:** Checked refresh handler',
      '',
      '### [?] F-2 (F-2) · `src/only-file.ts` · commit ?',
      '**Rationale:** ',
      '**Variants checked:** ',
      '',
      '### [?] F-3 (F-3) · `?` · commit ?',
      '**Rationale:** ',
      '**Variants checked:** ',
      '',
      '## Rejected by reviewer',
      '- F-4 Strict header check — Breaks backward compat',
      '- F-5  — ',
      '',
      '## Skipped',
      '- F-6 Stale hunk — Patch did not apply',
      '- F-7  — no_patch',
      '',
    ].join('\n'),
  )
})
